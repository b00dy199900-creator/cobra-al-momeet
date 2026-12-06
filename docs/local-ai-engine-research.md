# بحث محرك الذكاء الاصطناعي المحلي للعين

## القرار المبدئي

استخدام LiteRT-LM عبر Kotlin داخل وحدة Expo Android المحلية، مع نموذج Gemma 3n E2B بصيغة LiteRT-LM يدعم النص والصورة. يظل هذا مرشحًا للتجربة لا اعتمادًا نهائيًا؛ لا توجد نتيجة أداء أو دقة على Infinix HOT 40 Pro بعد.

## الأدلة والقيود

- توثيق LiteRT-LM الرسمي يصف طبقة تشغيل جاهزة للإنتاج، ويعرض واجهة Android/Kotlin مع دعم `Content.ImageBytes` و`Content.ImageFile` للنماذج متعددة الوسائط. استدعاء التهيئة قد يستغرق ثواني، ويجب أن يجري خارج خيط الواجهة. المصدر: https://ai.google.dev/edge/litert-lm/android
- صفحة Android الرسمية توصي بملف `.litertlm` خارجي عن APK وباستخدام مسار مطلق. كما توثق إصدارات المكتبة عبر Google Maven. نسخة Maven الحالية وقت البحث هي `0.20.1` وفق metadata: https://dl.google.com/dl/android/maven2/com/google/ai/edge/litertlm/litertlm-android/maven-metadata.xml
- فهرس ملفات نموذج Google Gemma 3n E2B على Hugging Face يعرض `gemma-3n-E2B-it-int4.litertlm` بحجم 3,655,827,456 بايت، أي نحو 3.66 GB عشريًا؛ لهذا تشترط شاشة الاستيراد قرابة 3.9 GB فارغة مع هامش. لم نستطع قراءة بصمة SHA-256 للملف المقيد دون صلاحية الوصول، لذا فحص الاسم والحجم يتحققان من النسخة/الاكتمال المتوقعين ولا يثبتان أصالة الملف تشفيريًا. قبول شروط Gemma والتنزيل مسؤولية المستخدم؛ لا تدخل الأوزان في APK أو Git. المصدر: https://huggingface.co/api/models/google/gemma-3n-E2B-it-litert-lm/tree/main?recursive=true&expand=true
- بطاقة النموذج تعرض قياسات CPU على Samsung S24 Ultra، لكنها لا تعرض قياسًا لهاتف Helio G99. لذلك لا يمكن استنتاج زمن الاستجابة أو الذاكرة أو الحرارة على Infinix HOT 40 Pro من هذه الأرقام. المصدر: https://huggingface.co/google/gemma-3n-E2B-it-litert-lm
- توثيق Gemma يشرح التشغيل المحلي ومكونات الرؤية وأساليب تخفيف الذاكرة مثل PLE caching وconditional parameter loading. المصدر: https://ai.google.dev/gemma/docs/gemma-3n
- توثيق LiteRT-LM يذكر CPU وGPU وNPU كخلفيات ممكنة، لكن دعم الخلفية لا يضمن توفرها أو سرعتها على جهاز بعينه. يبدأ التنفيذ الآمن على CPU، ولا يفعّل GPU/NPU إلا بعد اختبار فعلي. المصدر: https://ai.google.dev/edge/litert-lm/overview
- Google ML Kit يدعم نموذج OCR مضمّنًا محليًا؛ صفحة Android تذكر أنه يُربط بالتطبيق مباشرة ويعمل فورًا، ويزيد الحجم قرابة 4 MB لكل script/architecture، ومتطلبه Android API 23+. استخدمنا Latin recognition للتحقق من ظهور الأصل والفريم في اللقطة قبل استدعاء Gemma، دون رفع الصورة. المصدر: https://developers.google.com/ml-kit/vision/text-recognition/v2/android
- Android Expo module يسمح بكتابة Kotlin لتكاملات أصلية، لكنه يحتاج development build. المصدر: https://docs.expo.dev/modules/overview/

## أثر ذلك على المنتج

لا تحتاج رؤية الرسم محليًا إلى عينات منصة `assets`/`getCandlesTimeframes`/`getCandles`. هذه العينات تبقى مطلوبة لموصل السوق ومطابقة الأصل/الفريم. النموذج المحلي يستطيع فحص صورة الرسم داخل الذاكرة فقط؛ لا تُحفظ اللقطة ولا تُرفع. إلى أن يصل ملف النموذج ويُختبر على الهاتف، يجب أن تعرض العين حالة «النموذج غير جاهز» أو خطأ بدل إشارة.
