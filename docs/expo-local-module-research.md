# بحث تكامل Kotlin المحلي للعين

تاريخ التحقق: 6 ديسمبر 2026.

توضح وثائق Expo الرسمية أن الوحدة الأصلية المحلية يمكن إنشاؤها داخل مشروع قائم عبر `create-expo-module --local`. يضعها المسار الافتراضي في `modules/<module-name>` مع Android و`src` و`expo-module.config.json`، وتُكتشف تلقائيًا بواسطة Expo Autolinking عندما يحتوي الجذر على ملف تهيئة الوحدة ويعلن المنصة Android. يتطلب اختبار كود Kotlin تشغيل بناء Android مخصص؛ تعديل ملفات Kotlin وحده لا يجعله متاحًا في Expo Go.

تعرض وثائق Expo Module API `Module` و`ModuleDefinition` و`AsyncFunction` وواجهات الأحداث ودورة الحياة. يجب وضع طلب موافقة MediaProjection في تفاعل واضح من المستخدم، وربط خدمة foreground وإغلاق الموارد بدورة حياة الجلسة. لا يجوز اعتبار واجهة Typescript mock أو web preview اختبارًا لالتقاط Android.

المصادر: [Expo Modules API — Get started](https://docs.expo.dev/modules/get-started/)؛ [Expo Autolinking](https://docs.expo.dev/modules/autolinking/)؛ [Expo Config plugin and native module tutorial](https://docs.expo.dev/modules/config-plugin-and-native-module-tutorial/)؛ [Expo Module API](https://docs.expo.dev/modules/module-api/)؛ [Android Media projection](https://developer.android.com/media/grow/media-projection).

## ما لم يتم تنفيذه أو اختباره بعد

لم تُنشأ وحدة Kotlin بعد. يجب تنفيذ foreground service وإذن MediaProjection عبر config plugin والوحدة المحلية، والتحقق من الإلغاء وتحرير الموارد وعدم إرسال الصور، ثم إجراء development build وتجربة حقيقية على جهاز Infinix HOT 40 Pro. لم يُحدد بعد النموذج المحلي أو دقته.
