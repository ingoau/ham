# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers @kotlinx.serialization.Serializable class com.ingoau.ham.** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.ingoau.ham.**$$serializer { *; }
# Jsoup's optional re2j dependency
-dontwarn com.google.re2j.**
