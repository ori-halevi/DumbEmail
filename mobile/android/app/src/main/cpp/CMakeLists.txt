cmake_minimum_required(VERSION 3.22)
project(node-bridge)

# Our self-built libnode.so is a PREBUILT shared library, not something CMake
# compiles here. It lives in jniLibs/<abi>/ so Gradle also packages it into the
# APK; we only need to link against it.
add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES
  IMPORTED_LOCATION ${CMAKE_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so)

add_library(node-bridge SHARED node-bridge.cpp)

target_link_libraries(node-bridge
  node        # node::Start
  log         # __android_log_write — the stdio pump
  android)
