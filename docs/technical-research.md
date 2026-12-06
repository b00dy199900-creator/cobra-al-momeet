

## تنفيذ أولي للالتقاط المحلي

وفق وثائق Android الرسمية، يلزم طلب موافقة المستخدم لكل جلسة MediaProjection، واستخدام خدمة foreground من نوع `mediaProjection`، ثم تحرير `VirtualDisplay` والسطح عند توقف الإسقاط. أضيفت وحدة Expo محلية Android-only تطلب الإذن، وتبدأ خدمة غير مصدّرة ذات إشعار ظاهر وزر إيقاف. الإطارات الواردة إلى `ImageReader` تُغلق مباشرة داخل callback؛ لا تُنسخ بكسلات ولا تحفظ أو تسجل أو ترسل.

تُظهر وثائق Expo أن الوحدة المحلية تُكتشف من `modules/` إذا احتوت `expo-module.config.json`. تحققنا من ظهور `expo.modules.eyecapture.EyeCaptureModule` في ناتج Autolinking ونجح `pnpm check`. لا يوجد Android SDK في Sandbox، ولذلك لم يحدث compile لـKotlin أو native build أو اختبار فعلي لإذن Android والإشعار ودورة حياة MediaProjection. شاشة التطبيق تصفها صراحة بأنها «التقاط فقط»، ولا تدّعي أنها تحلل الشارت. لا يبدأ اختبار الجهاز حتى يُنشأ Android development build ويُجرّب على الهاتف.

المصادر: [Android Developers — Media projection](https://developer.android.com/media/grow/media-projection)؛ [Expo Modules API — Get started](https://docs.expo.dev/modules/get-started/)؛ [Expo Autolinking](https://docs.expo.dev/modules/autolinking/)؛ [Expo Module API — Activity result and lifecycle](https://docs.expo.dev/modules/module-api/).
