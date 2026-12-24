# راهنمای ساخت اینستالر بتای ویندوز و آماده‌سازی آپدیتر

تمام تنظیمات پایهٔ دسکتاپ **EcoCore Design Studio** آماده است:
- شناسه دائمی برنامه: `com.ecocore.designstudio`
- آیکون‌های شفاف جدید (با همهٔ رزولوشن‌های ویندوز در `src-tauri/icons/icon.ico` و `public/favicon.png`)
- خروجی نصبی **NSIS (`.exe`)** با نصب بدون نیاز به دسترسی ادمین (`currentUser`) و فشرده‌سازی `lzma`
- گردش‌کار خودکار ساخت ویندوز در `.github/workflows/release-windows.yml`

## ۱. گرفتن اولین اینستالر بتای ویندوز (الان)
1. پروژه را روی GitHub Push کن.
2. در تب **Actions** روی **Release Windows (EcoCore Design Studio)** کلیک کن و **Run workflow** را بزن (یا یک تگ مثل `v0.1.0-beta.1` Push کن).
3. بعد از پایان ساخت، فایل `.exe` از بخش **Artifacts** (یا **Draft Releases**) قابل دانلود است.

## ۲. اتصال اکوبات به پلتفرم‌های هوش مصنوعی در نسخهٔ ویندوز
اکوبات از دو حالت پشتیبانی می‌کند:
- **مدل‌های محلی (Ollama / LM Studio):** مستقیم در نسخهٔ نصبی ویندوز کار می‌کنند.
- **پلتفرم‌های ابری (Gemini, OpenAI, Anthropic, OpenRouter, DeepSeek, Groq, Custom):** الان از طریق آدرس `/api/ecobot/*` کار می‌کنند. در نسخهٔ ویندوز می‌توانید یکی از این دو روش را استفاده کنید:
  1. متغیر `VITE_ECOBOT_API_BASE` را در تنظیمات Repository Variables گیت‌هاب روی آدرس HTTPS سرور پراکسی خودتان تنظیم کنید (یا در همان دستگاه از کلید `ecobot.apiBaseUrl.v1` در `localStorage` مقداردهی کنید).
  2. (پیشنهاد بعدی برای مستقل‌شدن کامل بدون سرور): افزودن یک فرمان سبک Rust در `src-tauri/src/lib.rs` تا درخواست‌های مستقیم کلید کاربر (BYOK) از داخل برنامه بدون محدودیت CORS ارسال شوند.

## ۳. فعال‌کردن آپدیتر خودکار برای نسخه‌های بعدی
1. یک‌بار کلید امضای آپدیتر بساز و بک‌آپ آفلاین بگیر:
   ```bash
   npx tauri signer generate -w ~/.tauri/ecocore.key
   ```
2. مقدار کلید خصوصی را در GitHub Secrets با نام `TAURI_SIGNING_PRIVATE_KEY` (و در صورت داشتن رمز در `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) ثبت کن.
3. بعد از ساخت کلید عمومی، `tauri-plugin-updater` و `tauri-plugin-process` را به `src-tauri` اضافه کرده و آدرس `latest.json` گیت‌هاب را ثبت می‌کنیم تا هر ریلیز تگ‌خورده خودکار برای کاربران نصب‌شده آپدیت شود.
