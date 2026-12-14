# Cobra Screen Capture

وحدة Android مستقلة لتطبيق كوبرا. تطلب إذن `MediaProjection`، وتشغل `Foreground Service` من نوع `mediaProjection`، وتفتح `VirtualDisplay` مع `ImageReader` لالتقاط أحدث إطار من الشاشة دون الاحتفاظ بإطارات متراكمة.

الويب وExpo Go يعيدان حالة غير مدعومة؛ يلزم Android Development Build أو APK فعلي.

بعد التقاط JPEG من الجسر، يستخدم التطبيق المسار المحمي `analysis.analyzeFrame` لرفع اللقطة إلى التخزين الخاص ثم تمرير رابط مؤقت إلى نموذج الرؤية السحابي. لا توضع مفاتيح التخزين أو الذكاء الاصطناعي داخل APK.
