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
#include <stdlib.h>
#include <string.h>
#include <string>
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
static int g_pipe[2];
static pthread_t g_log_thread;

static void* log_pump(void*) {
  ssize_t n;
  char buf[2048];
  std::string line;
  while ((n = read(g_pipe[0], buf, sizeof(buf) - 1)) > 0) {
    buf[n] = '\0';
    line += buf;
    // Log whole lines: logcat truncates long entries, and a half line read from
    // a partial pipe write would be split at an arbitrary byte.
    size_t nl;
    while ((nl = line.find('\n')) != std::string::npos) {
      __android_log_write(ANDROID_LOG_INFO, TAG, line.substr(0, nl).c_str());
      line.erase(0, nl + 1);
    }
  }
  return nullptr;
}

static void redirect_stdio_to_logcat() {
  setvbuf(stdout, nullptr, _IOLBF, 0);  // line-buffered: flush per console.log
  setvbuf(stderr, nullptr, _IONBF, 0);  // unbuffered: never lose a crash message
  if (pipe(g_pipe) != 0) {
    LOGE("pipe() failed; node stdout will be invisible");
    return;
  }
  dup2(g_pipe[1], STDOUT_FILENO);
  dup2(g_pipe[1], STDERR_FILENO);
  if (pthread_create(&g_log_thread, nullptr, log_pump, nullptr) != 0) {
    LOGE("could not start the log pump thread");
    return;
  }
  pthread_detach(g_log_thread);
}

// ------------------------------------------------------------------ node thread
// node::Start() runs the event loop and does not return while the app lives, so
// it cannot run on the Android main thread.
struct StartArgs {
  std::string main_script;
};

static void* node_thread(void* raw) {
  StartArgs* a = static_cast<StartArgs*>(raw);

  // argv must outlive node::Start, and node mutates argv in place, so hand it
  // writable buffers we own rather than pointers into std::string internals.
  std::vector<std::string> args = {"node", a->main_script};
  std::vector<char*> argv;
  std::vector<std::vector<char>> storage;
  storage.reserve(args.size());
  for (const auto& s : args) {
    storage.emplace_back(s.begin(), s.end());
    storage.back().push_back('\0');
    argv.push_back(storage.back().data());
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

extern "C" JNIEXPORT jstring JNICALL
Java_com_dumbemail_app_NodeRuntime_nativeStart(
    JNIEnv* env, jclass,
    jstring jMainScript, jstring jCacheDir, jstring jNoBackupDir,
    jstring jFilesDir, jstring jDbPath, jint jPort) {
  static bool started = false;
  if (started) return jstr(env, "already started");
  started = true;

  redirect_stdio_to_logcat();

  const std::string mainScript = take(env, jMainScript);
  const std::string cacheDir = take(env, jCacheDir);
  const std::string noBackupDir = take(env, jNoBackupDir);
  const std::string filesDir = take(env, jFilesDir);
  const std::string dbPath = take(env, jDbPath);
  const std::string port = std::to_string(static_cast<int>(jPort));

  // These are read once, during bootstrap, so they must be set before Start().
  // TMPDIR especially: Android has no /tmp and the app process starts without
  // it, so os.tmpdir() would point at a path that does not exist and every
  // dependency writing there would fail with ENOENT.
  //
  // They are read through SafeGetenv(), which upstream declines when a process
  // looks privileged. An Android app is forked from the zygote without exec(),
  // so it inherits AT_SECURE=1 while running unprivileged — upstream would
  // refuse every one of these in every Android app. Patch 07 of the series
  // relaxes that for NODE_MOBILE builds, which is the only reason setting
  // TMPDIR here works at all.
  setenv("TMPDIR", cacheDir.c_str(), 1);
  setenv("HOME", filesDir.c_str(), 1);
  setenv("DE_CACHE_DIR", cacheDir.c_str(), 1);
  setenv("DE_NOBACKUP_DIR", noBackupDir.c_str(), 1);
  setenv("DE_DB_PATH", dbPath.c_str(), 1);
  setenv("DE_PORT", port.c_str(), 1);

  LOGI("env: TMPDIR=%s", cacheDir.c_str());
  LOGI("env: DE_DB_PATH=%s", dbPath.c_str());
  LOGI("env: DE_PORT=%s", port.c_str());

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
