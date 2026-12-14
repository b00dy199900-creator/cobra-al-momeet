# Cobra Screen Capture

وحدة Android مستقلة لتطبيق كوبرا. تطلب إذن `MediaProjection`، وتشغل `Foreground Service` من نوع `mediaProjection`، وتفتح `VirtualDisplay` مع `ImageReader` لالتقاط أحدث إطار من الشاشة دون الاحتفاظ بإطارات متراكمة.

الويب وExpo Go يعيدان حالة غير مدعومة؛ يلزم Android Development Build أو APK فعلي.

يلتقط الجسر JPEG واحدًا كل 60 ثانية. بعد كل لقطة يستخدم التطبيق المسار المحمي `analysis.analyzeFrame` لرفعها إلى التخزين الخاص ثم تمرير رابط مؤقت إلى نموذج الرؤية السحابي. اختيار 1m–8m يحدد فاصل/سياق التحليل فقط ولا يغيّر معدل اللقطات. لا توضع مفاتيح التخزين أو الذكاء الاصطناعي داخل APK.
