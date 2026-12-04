# MediCore — سامانه نمایشی مدیریت درمان (همه داده‌ها فرضی است)

معماری: `Flutter app → HTTPS REST API (Node/Express) → PostgreSQL`

```
backend/   API (Express, JWT, RBAC, WebSocket /ws, Swagger در /docs)
database/  مایگریشن SQL
docs/      openapi.yaml
mobile/    کد Flutter (lib/ + pubspec.yaml)
```

## ۱) ساخت دیتابیس PostgreSQL
محلی: `docker compose up -d db` (یا هر Postgres 14+). ابری: Render / Railway / Neon / Supabase و گرفتن `DATABASE_URL`.

## ۲) متغیرهای محیطی
```
cd backend && cp .env.example .env
```
مقادیر `DATABASE_URL`، `JWT_ACCESS_SECRET`، `JWT_REFRESH_SECRET` را پر کنید (رشته تصادفی بلند: `openssl rand -hex 48`). هیچ رمزی داخل APK نیست.

## ۳) مایگریشن، ۴) داده نمونه، ۵) اجرا
```
npm install
npm run migrate
npm run seed        # رمز همه حساب‌های دمو: Demo@12345
npm start           # http://localhost:3000  ، مستندات: /docs
API=http://localhost:3000 npm run test:flow   # تست جریان کامل (رزرو، نسخه، آزمایش، RBAC، صف)
```
حساب‌های دمو: `patient|doctor|nurse|admin|reception|lab|pharmacy|emergency@demo.test`
(`unverified.doctor@demo.test` برای دیدن محدودیت حساب تأییدنشده.)

## ۶) استقرار آنلاین
- **Render:** `render.yaml` را در ریشه ریپو بگذارید ← New → Blueprint. دیتابیس و سرویس با HTTPS خودکار ساخته می‌شود.
- **Docker (هر VPS):** `docker compose up -d --build` و پشت Nginx/Caddy با گواهی Let's Encrypt قرار دهید (`reverse_proxy localhost:3000`، بدون فراموشی WebSocket).
- بعد از استقرار یک‌بار `npm run seed` را روی دیتابیس تولید بزنید (فقط برای دمو).
- برای تولید واقعی `CORS_ORIGIN` را محدود کنید و ارسال ایمیل/پیامک فراموشی رمز و FCM را در `util.js` و `routes/auth.js` (جاهای TODO) وصل کنید.

## ۷) آدرس API در Flutter
آدرس در زمان بیلد داده می‌شود (در کد ثابت نیست):
`--dart-define=API_URL=https://api.your-domain.com`

## ۸) ساخت APK و ۹) AAB
پوشه `android/` توسط خود Flutter ساخته می‌شود:
```
cd mobile
flutter create . --platforms=android --org com.example.medicore   # فقط یک‌بار؛ lib/ و pubspec.yaml شما حفظ می‌شود
flutter pub get
```
در `android/app/src/main/AndroidManifest.xml` داخل `<manifest>` اضافه کنید: `<uses-permission android:name="android.permission.INTERNET"/>`
و `minSdkVersion 23` در `android/app/build.gradle`.

امضا: `keytool -genkey -v -keystore medicore.jks -keyalg RSA -keysize 2048 -validity 10000 -alias medicore`
فایل `android/key.properties` (storePassword, keyPassword, keyAlias, storeFile) بسازید و در `build.gradle` به `signingConfigs.release` وصل کنید (راهنما: docs.flutter.dev/deployment/android).
```
flutter build apk --release --dart-define=API_URL=https://api.your-domain.com
flutter build appbundle --release --dart-define=API_URL=https://api.your-domain.com
```
خروجی: `build/app/outputs/flutter-apk/app-release.apk` و `build/app/outputs/bundle/release/app-release.aab`.
نکته: برای ارتباط HTTP غیر امن فقط در توسعه (`http://10.0.2.2:3000`) باید cleartext مجاز شود؛ در تولید فقط HTTPS.

## امنیت و ایمنی پزشکی
- RBAC سمت سرور (`requireRole`)، حساب‌های حرفه‌ای تا تأیید مدیر دسترسی کامل ندارند، دسترسی به پرونده فقط برای خود بیمار یا پزشکِ دارای نوبت/نسخه برای او، ثبت در `audit_logs`.
- جلوگیری از رزرو تکراری: قفل ردیف اسلات + ایندکس یکتای جزئی در دیتابیس.
- رمز با bcrypt، توکن دسترسی کوتاه‌مدت + refresh چرخشی، Rate limit، اعتبارسنجی zod، کوئری‌های پارامتری.
- هیچ بخش هوش مصنوعی تشخیصی/تجویزی وجود ندارد؛ تصمیم‌های پزشکی با کادر درمان است.
