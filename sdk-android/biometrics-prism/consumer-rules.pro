# The capture activity is started by class name from the add-on itself.
-keep class com.onetwoid.sdk.biometrics.prism.PrismCaptureActivity { *; }

# Prism's AAR ships no consumer rules (its proguard.txt is empty), so keep it and MediaPipe whole rather
# than guess what a minified app may strip.
-keep class com.prismid.sdk.** { *; }
# No -dontwarn for com.prismid.sdk: R8 must report a class the AAR needs and no dependency brings
# (androidx.viewbinding was one, 2026-11-18). Prism 1.6.0 still ships an empty proguard.txt..
-keep class com.google.mediapipe.** { *; }
-dontwarn com.google.mediapipe.**

# MediaPipe tasks-vision 0.10.14 ships AutoValue's annotation processor (shaded JavaPoet) at runtime,
# which refers to javax.lang.model, absent on Android. Never called at runtime.
-dontwarn javax.lang.model.**
-dontwarn autovalue.shaded.**
-dontwarn com.google.auto.value.**
