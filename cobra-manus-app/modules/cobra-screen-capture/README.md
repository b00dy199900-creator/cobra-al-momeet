# Cobra Screen Capture

وحدة Android مستقلة لتطبيق كوبرا. تطلب إذن `MediaProjection`، وتشغل `Foreground Service` من نوع `mediaProjection`، وتفتح `VirtualDisplay` مع `ImageReader` لالتقاط أحدث إطار من الشاشة دون الاحتفاظ بإطارات متراكمة.

الويب وExpo Go يعيدان حالة غير مدعومة؛ يلزم Android Development Build أو APK فعلي. إرسال الإطار لعقد التحليل السحابي سيضاف فوق هذه الطبقة بعد اختبار البناء على Android.
