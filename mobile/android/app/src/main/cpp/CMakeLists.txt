cmake_minimum_required(VERSION 3.22)
project(node-bridge)

# Our self-built libnode.so is a PREBUILT shared library, not something CMake
# compiles here. It lives in jniLibs/<abi>/ so Gradle also packages it into the
# APK; we only need to link against it.
#
# TWO SOURCE SETS, searched in order. What ships lives in src/main. The x86_64
# runtime, which exists only so an emulator can run an Android version other
# than the one test phone's, lives in src/debug instead — a source set the
# release build cannot see at all. That is a stronger guarantee than an
# abiFilters line, which somebody could widen without knowing what it was
# holding back, and this file has to agree with it or the bridge fails to link.
set(NODE_LIB ${CMAKE_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so)
if(NOT EXISTS ${NODE_LIB})
  set(NODE_LIB ${CMAKE_SOURCE_DIR}/../../debug/jniLibs/${ANDROID_ABI}/libnode.so)
endif()
if(NOT EXISTS ${NODE_LIB})
  message(FATAL_ERROR
    "No libnode.so for ${ANDROID_ABI}. It is a build output and is never committed: "
    "see mobile/.gitignore for where to get one, and drop it in "
    "app/src/main/jniLibs/${ANDROID_ABI}/ (or app/src/debug/jniLibs/${ANDROID_ABI}/ "
    "for an emulator-only ABI).")
endif()

add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES IMPORTED_LOCATION ${NODE_LIB})

add_library(node-bridge SHARED node-bridge.cpp)

target_link_libraries(node-bridge
  node        # node::Start
  log         # __android_log_write — the stdio pump
  android)
