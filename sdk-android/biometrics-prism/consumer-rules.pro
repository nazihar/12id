# The capture activity is started by class name from the add-on itself.
-keep class com.onetwoid.sdk.biometrics.prism.PrismCaptureActivity { *; }

# Prism's AAR ships no consumer rules (its proguard.txt is empty), so keep it and MediaPipe whole rather
# than guess what a minified app may strip.
-keep class com.bankvision.sdk.** { *; }
-dontwarn com.bankvision.sdk.**
-keep class com.google.mediapipe.** { *; }
-dontwarn com.google.mediapipe.**

# MediaPipe tasks-vision 0.10.14 ships AutoValue's annotation processor (shaded JavaPoet) at runtime,
# which refers to javax.lang.model, absent on Android. Never called at runtime.
-dontwarn javax.lang.model.**
-dontwarn autovalue.shaded.**
-dontwarn com.google.auto.value.**
