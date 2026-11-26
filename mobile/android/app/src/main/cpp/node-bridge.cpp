// JNI bridge: starts our self-built nodejs-mobile runtime inside the app process.
//
// Three jobs, in this order, and the order matters:
//   1. route stdout/stderr to logcat   — otherwise console.log() vanishes
//   2. set the environment             — read ONCE during node bootstrap
//   3. call node::Start on its own thread — it does not return until the loop ends
#include <jni.h>
#include <android/log.h>
#include <pthread.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <utility>
#include <vector>

#define TAG "DumbEmailNode"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

// Declared rather than pulled from node.h: one symbol is cheaper than a header
// tree, and a link failure tells us immediately if the library stops exporting
// it. Verified present in our build: _ZN4node5StartEiPPc.
namespace node {
int Start(int argc, char* argv[]);
}

// --------------------------------------------------------------- stdio → logcat
// An embedded runtime inherits the app process's stdout, which on Android goes
// nowhere. Without this, every console.log() and every uncaught stack trace is
// silently discarded — the single most expensive thing to debug blind.
static pthread_t g_log_thread;
static std::string g_log_path;

/** Follow the log file and mirror whole lines into logcat, so `adb logcat` still
 *  shows node's output live. Purely a convenience — the file is the record. */
static void* log_tail(void*) {
  const int fd = open(g_log_path.c_str(), O_RDONLY);
  if (fd < 0) return nullptr;
  char buf[2048];
  std::string line;
  for (;;) {
    const ssize_t n = read(fd, buf, sizeof(buf) - 1);
    if (n > 0) {
      buf[n] = '\0';
      line += buf;
      // Whole lines only: logcat entries are per-line, and a read that lands
      // mid-write would otherwise split a message at an arbitrary byte.
      size_t nl;
      while ((nl = line.find('\n')) != std::string::npos) {
        __android_log_write(ANDROID_LOG_INFO, TAG, line.substr(0, nl).c_str());
        line.erase(0, nl + 1);
      }
    } else {
      // At EOF: wait for the writer instead of spinning.
      usleep(200 * 1000);
    }
  }
}

// Writes go to a FILE first, and a thread tails that file into logcat.
//
// The obvious design — dup2 onto a pipe and pump it straight to logcat — loses
// exactly the output that matters most. Next's standalone server ends with
// `.catch(err => { console.error(err); process.exit(1) })`, and process.exit()
// leaves through libc exit(), killing the process before the pump thread is
// ever scheduled to read what was just written. The boot error disappears and
// the app simply vanishes with an empty log.
//
// Going through a file removes the race: once write() returns, the bytes are the
// kernel's and survive the process. The tail thread is then only a convenience
// for watching live, and losing its tail costs nothing.
static void redirect_stdio_to_file(const std::string& log_path, bool tail_to_logcat) {
  setvbuf(stdout, nullptr, _IOLBF, 0);  // line-buffered: flush per console.log
  setvbuf(stderr, nullptr, _IONBF, 0);  // unbuffered: never lose a crash message

  const int fd = open(log_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (fd < 0) {
    LOGE("cannot open %s for node output (%s)", log_path.c_str(), strerror(errno));
    return;
  }
  dup2(fd, STDOUT_FILENO);
  dup2(fd, STDERR_FILENO);
  if (fd > STDERR_FILENO) close(fd);
  LOGI("node stdout/stderr -> %s", log_path.c_str());

  g_log_path = log_path;
  // Only when someone is actually watching. This thread wakes five times a
  // second for the life of the process, and the process is deliberately kept
  // alive for hours by the foreground service — so in a release build it is a
  // permanent battery cost for output nobody can read. The file still has
  // everything either way; this only mirrors it into logcat.
  // Passed in, NOT read from the environment: this runs before the env array is
  // applied with setenv(), so getenv() here would always answer "unset" and the
  // tail would be silently off even in a debug build.
  if (!tail_to_logcat) {
    LOGI("log tail disabled; node output is in the file only");
  } else if (pthread_create(&g_log_thread, nullptr, log_tail, nullptr) == 0) {
    pthread_detach(g_log_thread);
  } else {
    LOGE("log tail thread failed to start; the file still has everything");
  }
}

// ------------------------------------------------------------------ node thread
// node::Start() runs the event loop and does not return while the app lives, so
// it cannot run on the Android main thread.
struct StartArgs {
  std::string main_script;
};

static void* node_thread(void* raw) {
  StartArgs* a = static_cast<StartArgs*>(raw);

  // argv MUST live in ONE CONTIGUOUS BLOCK, and must outlive node::Start.
  //
  // This is not a style preference. libuv changes the process title by writing
  // over the argv region in place, and it works out how much room it has by
  // measuring from argv[0] to the end of the last string — assuming the kernel
  // laid them out back to back, as it does for a real process. Hand it one
  // separately-allocated buffer per argument and that span is a meaningless
  // distance between two unrelated heap blocks, so uv_set_process_title()
  // memsets across whatever lies between them and the app dies on SIGABRT
  // inside __memset_aarch64, during bootstrap, before any JS can report it.
  //
  // Leaked on purpose: node keeps the pointers for the life of the process and
  // mutates them in place.
  const std::vector<std::string> args = {"node", a->main_script};
  size_t total = 0;
  for (const auto& s : args) total += s.size() + 1;

  char* block = static_cast<char*>(malloc(total));
  std::vector<char*> argv;
  argv.reserve(args.size() + 1);
  char* cursor = block;
  for (const auto& s : args) {
    memcpy(cursor, s.c_str(), s.size() + 1);
    argv.push_back(cursor);
    cursor += s.size() + 1;
  }
  argv.push_back(nullptr);

  LOGI("node::Start(%d, [node, %s])", static_cast<int>(args.size()), a->main_script.c_str());
  const int code = node::Start(static_cast<int>(args.size()), argv.data());
  // Reached only if the event loop drains — for the relay that means the HTTP
  // listener closed, which is a bug worth seeing rather than a silent exit.
  LOGI("node::Start returned %d (event loop drained)", code);
  delete a;
  return nullptr;
}

static jstring jstr(JNIEnv* env, const char* s) { return env->NewStringUTF(s ? s : ""); }

static std::string take(JNIEnv* env, jstring s) {
  if (s == nullptr) return {};
  const char* c = env->GetStringUTFChars(s, nullptr);
  std::string out(c ? c : "");
  if (c) env->ReleaseStringUTFChars(s, c);
  return out;
}

/** Names whose values must never be logged. The environment carries the
 *  device's own AUTH_SECRET and FIELD_ENCRYPTION_KEY, and logcat is readable by
 *  anyone with adb — printing them once would undo the point of generating them
 *  on-device instead of shipping them in the APK. */
static bool is_secret(const std::string& name) {
  return name.find("SECRET") != std::string::npos ||
         name.find("KEY") != std::string::npos ||
         name.find("TOKEN") != std::string::npos ||
         name.find("PASSWORD") != std::string::npos;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_dumbemail_app_NodeRuntime_nativeStart(
    JNIEnv* env, jclass, jstring jMainScript, jobjectArray jEnv) {
  static bool started = false;
  if (started) return jstr(env, "already started");
  started = true;

  const std::string mainScript = take(env, jMainScript);

  // The environment is read ONCE, during node's bootstrap, so every variable has
  // to be in place before Start(). TMPDIR especially: Android has no /tmp and an
  // app process starts without the variable, so os.tmpdir() would name a path
  // that does not exist and anything writing there would fail with ENOENT.
  //
  // Several of these go through SafeGetenv(), which upstream declines when a
  // process looks privileged. An Android app is forked from the zygote without
  // exec(), so it inherits AT_SECURE=1 while running unprivileged — upstream
  // would refuse them in every Android app, permanently. Patch 07 of the series
  // relaxes that for NODE_MOBILE builds, which is the only reason setting
  // TMPDIR here works at all.
  const jsize n = jEnv ? env->GetArrayLength(jEnv) : 0;
  std::vector<std::pair<std::string, std::string>> vars;
  for (jsize i = 0; i + 1 < n; i += 2) {
    jstring jk = static_cast<jstring>(env->GetObjectArrayElement(jEnv, i));
    jstring jv = static_cast<jstring>(env->GetObjectArrayElement(jEnv, i + 1));
    vars.emplace_back(take(env, jk), take(env, jv));
    env->DeleteLocalRef(jk);
    env->DeleteLocalRef(jv);
  }

  // Redirect stdio BEFORE anything node-related can write, but only after we
  // know where the log goes — and whether anyone is watching it.
  std::string log_path;
  bool tail_to_logcat = false;
  for (const auto& kv : vars) {
    if (kv.first == "DE_LOG_PATH") log_path = kv.second;
    else if (kv.first == "DE_LOG_TAIL" && !kv.second.empty()) tail_to_logcat = true;
  }
  if (!log_path.empty()) redirect_stdio_to_file(log_path, tail_to_logcat);

  for (const auto& kv : vars) {
    if (kv.first.empty()) continue;
    setenv(kv.first.c_str(), kv.second.c_str(), 1);
    LOGI("env: %s=%s", kv.first.c_str(), is_secret(kv.first) ? "<redacted>" : kv.second.c_str());
  }

  StartArgs* a = new StartArgs{mainScript};
  pthread_t t;
  if (pthread_create(&t, nullptr, node_thread, a) != 0) {
    delete a;
    started = false;
    LOGE("pthread_create for the node thread failed");
    return jstr(env, "pthread_create failed");
  }
  pthread_detach(t);
  return jstr(env, "started");
}
