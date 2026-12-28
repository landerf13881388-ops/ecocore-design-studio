import { useStudioPreferences, isRtlLanguage, type AppLanguage } from './studio-preferences';

export interface AppLanguageSpec {
  readonly id: AppLanguage;
  readonly code: string;
  readonly nativeName: string;
  readonly englishName: string;
  readonly dir: 'ltr' | 'rtl';
  readonly dirLabel: string;
}

export const APP_LANGUAGES: readonly AppLanguageSpec[] = [
  { id: 'en', code: 'EN', nativeName: 'English', englishName: 'English', dir: 'ltr', dirLabel: 'LTR' },
  { id: 'fa', code: 'FA', nativeName: 'فارسی', englishName: 'Persian', dir: 'rtl', dirLabel: 'RTL' },
  { id: 'ar', code: 'AR', nativeName: 'العربية', englishName: 'Arabic', dir: 'rtl', dirLabel: 'RTL' },
  { id: 'zh', code: 'ZH', nativeName: '中文', englishName: 'Chinese', dir: 'ltr', dirLabel: 'LTR' },
  { id: 'ko', code: 'KO', nativeName: '한국어', englishName: 'Korean', dir: 'ltr', dirLabel: 'LTR' },
  { id: 'ru', code: 'RU', nativeName: 'Русский', englishName: 'Russian', dir: 'ltr', dirLabel: 'LTR' },
];

export interface UiDictionary {
  readonly common: {
    readonly close: string;
    readonly cancel: string;
    readonly back: string;
    readonly next: string;
    readonly skip: string;
    readonly retry: string;
    readonly done: string;
    readonly gotIt: string;
    readonly later: string;
    readonly version: string;
    readonly on: string;
    readonly off: string;
    readonly openOnGitHub: string;
    readonly releasePage: string;
    readonly loading: string;
  };
  readonly settings: {
    readonly title: string;
    readonly subtitle: string;
    readonly navGeneral: string;
    readonly navTheme: string;
    readonly navEditor: string;
    readonly navMotion: string;
    readonly navEcoBot: string;
    readonly navShortcuts: string;
    readonly navAbout: string;
    readonly generalTitle: string;
    readonly generalHint: string;
    readonly languageTitle: string;
    readonly languageDesc: string;
    readonly densityLabel: string;
    readonly densityDesc: string;
    readonly densityDefault: string;
    readonly densityCompact: string;
    readonly toastLabel: string;
    readonly toastDesc: string;
    readonly toastLeft: string;
    readonly toastCenter: string;
    readonly toastRight: string;
    readonly autoSaveLabel: string;
    readonly autoSaveDesc: string;
    readonly quickSetupLabel: string;
    readonly quickSetupDesc: string;
    readonly quickSetupBtn: string;
    readonly resetDefaults: string;
    readonly appearanceTitle: string;
    readonly appearanceHint: string;
    readonly canvasTitle: string;
    readonly canvasHint: string;
    readonly interfaceTitle: string;
    readonly editorTitle: string;
    readonly editorHint: string;
    readonly snapLabel: string;
    readonly snapDesc: string;
    readonly guidesLabel: string;
    readonly guidesDesc: string;
    readonly gridLabel: string;
    readonly gridDesc: string;
    readonly motionTitle: string;
    readonly motionHint: string;
    readonly presentQualityLabel: string;
    readonly presentQualityDesc: string;
    readonly qualityAuto: string;
    readonly qualityHigh: string;
    readonly qualityFast: string;
    readonly fpsLabel: string;
    readonly fpsDesc: string;
    readonly timeUnitLabel: string;
    readonly timeUnitDesc: string;
    readonly shortcutsTitle: string;
    readonly shortcutsHint: string;
    readonly shortcutsFilter: string;
    readonly shortcutsEmpty: string;
    readonly aboutTitle: string;
    readonly aboutHint: string;
    readonly aboutLine: string;
    readonly initialSetupBtn: string;
    readonly updatesTitle: string;
    readonly whatsNewBtn: string;
    readonly checkUpdatesBtn: string;
    readonly checkingBtn: string;
    readonly upToDate: string;
    readonly releaseNotesBtn: string;
    readonly webOnlyUpdates: string;
    readonly updateAvailable: string;
    readonly downloadInstall: string;
    readonly downloading: string;
    readonly installerLaunched: string;
    readonly installUpdate: string;
    readonly retryDownload: string;
    readonly openReleasePage: string;
  };
  readonly onboarding: {
    readonly eyebrow: string;
    readonly welcome: string;
    readonly subtitle: string;
    readonly stepLanguage: string;
    readonly stepAppearance: string;
    readonly stepDefaults: string;
    readonly langHeading: string;
    readonly langHint: string;
    readonly themeHeading: string;
    readonly themeHint: string;
    readonly previewTitle: string;
    readonly previewSample: string;
    readonly previewLayer: string;
    readonly previewReady: string;
    readonly defaultsHeading: string;
    readonly defaultsHint: string;
    readonly ecobotLabel: string;
    readonly ecobotDesc: string;
    readonly ecobotOffBadge: string;
    readonly ecobotOnBadge: string;
    readonly summaryTitle: string;
    readonly summaryLang: string;
    readonly summaryTheme: string;
    readonly summarySize: string;
    readonly summaryEcoBot: string;
    readonly footerNote: string;
    readonly finish: string;
  };
  readonly whatsNew: {
    readonly title: string;
    readonly installedEyebrow: string;
    readonly updateEyebrow: string;
    readonly loadingNotes: string;
    readonly runningTitle: string;
    readonly emptyNotes: string;
    readonly refreshNotes: string;
    readonly installBtn: string;
    readonly retryBtn: string;
    readonly launchedBtn: string;
  };
  readonly updateBadge: {
    readonly updateAvailable: string;
    readonly changes: string;
    readonly downloading: string;
    readonly launched: string;
    readonly updateFailed: string;
  };
  readonly startCenter: {
    readonly newBtn: string;
    readonly openBtn: string;
    readonly recentFiles: string;
    readonly emptyTitle: string;
    readonly emptySubtitle: string;
    readonly gridView: string;
    readonly listView: string;
    readonly recoveryTitle: string;
    readonly recoverBtn: string;
    readonly discardBtn: string;
    readonly loadingRecent: string;
  };
  readonly errorBoundary: {
    readonly eyebrow: string;
    readonly title: string;
    readonly desc: string;
    readonly reloadBtn: string;
    readonly resetUiBtn: string;
    readonly copyDetailsBtn: string;
    readonly copiedBtn: string;
    readonly detailsLabel: string;
  };
  readonly editorChrome: {
    readonly design: string;
    readonly motion: string;
    readonly flow: string;
    readonly code: string;
    readonly present: string;
    readonly exportBtn: string;
    readonly layers: string;
    readonly assets: string;
  };
}

const EN: UiDictionary = {
  common: {
    close: 'Close',
    cancel: 'Cancel',
    back: 'Back',
    next: 'Continue',
    skip: 'Skip for now',
    retry: 'Retry',
    done: 'Done',
    gotIt: 'Got it',
    later: 'Later',
    version: 'Version',
    on: 'On',
    off: 'Off',
    openOnGitHub: 'Open on GitHub',
    releasePage: 'Release page',
    loading: 'Loading…',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Personalize EcoCore Design Studio. Changes apply instantly.',
    navGeneral: 'General',
    navTheme: 'Theme',
    navEditor: 'Editor',
    navMotion: 'Motion',
    navEcoBot: 'EcoBot',
    navShortcuts: 'Shortcuts',
    navAbout: 'About',
    generalTitle: 'General & Language',
    generalHint: 'Pick your language, interface sizing, notifications, and workspace startup defaults.',
    languageTitle: 'Language',
    languageDesc: 'Choose the display language for setup, dialogs, settings, and start screen.',
    densityLabel: 'Interface Density',
    densityDesc: 'Tighten panels and inspector controls for smaller laptop displays.',
    densityDefault: 'Default',
    densityCompact: 'Compact',
    toastLabel: 'Notification Position',
    toastDesc: 'Choose where status toasts appear over the workspace.',
    toastLeft: 'Left',
    toastCenter: 'Center',
    toastRight: 'Right',
    autoSaveLabel: 'Local Auto-Save Recovery',
    autoSaveDesc: 'Keep an automatic local recovery snapshot as you work.',
    quickSetupLabel: 'Quick Setup Wizard',
    quickSetupDesc: 'Re-open the first-run panel to adjust language, theme, and defaults.',
    quickSetupBtn: 'Open setup',
    resetDefaults: 'Reset preferences to defaults',
    appearanceTitle: 'Appearance',
    appearanceHint: 'Colors of the app chrome — panels, menus, dialogs. Your choice survives restarts.',
    canvasTitle: 'Canvas',
    canvasHint: 'The pasteboard behind your artboards. You can also right-click empty canvas space to switch it.',
    interfaceTitle: 'Interface',
    editorTitle: 'Canvas & Editing',
    editorHint: 'Configure snapping, pixel alignment, and automatic local backups.',
    snapLabel: 'Snap to Pixel Grid',
    snapDesc: 'Keep layer coordinates and sizes crisp on whole pixels while dragging.',
    guidesLabel: 'Show Smart Guides',
    guidesDesc: 'Display live alignment and spacing guides while moving layers.',
    gridLabel: 'Grid Spacing',
    gridDesc: 'Base spacing unit used when nudging or snapping layers.',
    motionTitle: 'EcoMotion & Present Playback',
    motionHint: 'Tune timeline units and Present rendering quality for smooth playback on image-heavy screens.',
    presentQualityLabel: 'Present Render Quality',
    presentQualityDesc: 'Auto adapts canvas resolution in Fit W mode to eliminate lag on large images.',
    qualityAuto: 'Auto',
    qualityHigh: 'High',
    qualityFast: 'Fast',
    fpsLabel: 'Timeline Frame Rate',
    fpsDesc: 'Default playback and frame-step cadence in EcoMotion.',
    timeUnitLabel: 'Timeline Time Unit',
    timeUnitDesc: 'Preferred time readout format for keyframes and durations.',
    shortcutsTitle: 'Keyboard Shortcuts',
    shortcutsHint: 'Quick reference across Design, EcoMotion, EcoFlow, and Present.',
    shortcutsFilter: 'Filter shortcuts…',
    shortcutsEmpty: 'No shortcuts match',
    aboutTitle: 'About',
    aboutHint: 'A local-first design studio — your documents never leave your machine.',
    aboutLine: 'Built with Tauri, React and TypeScript.',
    initialSetupBtn: 'Initial setup',
    updatesTitle: 'Software Updates',
    whatsNewBtn: "What's New",
    checkUpdatesBtn: 'Check for updates',
    checkingBtn: 'Checking…',
    upToDate: "You're up to date",
    releaseNotesBtn: 'Release notes',
    webOnlyUpdates: 'Automatic updates are available in the Windows desktop app.',
    updateAvailable: 'Update available',
    downloadInstall: 'Download & install',
    downloading: 'Downloading',
    installerLaunched: 'Installer launched — follow setup to finish updating.',
    installUpdate: 'Install Update',
    retryDownload: 'Retry download',
    openReleasePage: 'Open release page',
  },
  onboarding: {
    eyebrow: 'Quick setup',
    welcome: 'Welcome to EcoCore Design Studio',
    subtitle: 'Tailor language, theme, interface size, and defaults in seconds.',
    stepLanguage: 'Language',
    stepAppearance: 'Theme & Size',
    stepDefaults: 'Defaults',
    langHeading: 'Choose your language',
    langHint: 'Applies instantly across dialogs, settings, and start screen.',
    themeHeading: 'Theme & interface size',
    themeHint: 'Click any theme or density option to preview live.',
    previewTitle: 'Live preview',
    previewSample: 'Design Studio Workspace',
    previewLayer: 'Hero Card · Auto Layout',
    previewReady: 'Ready to design',
    defaultsHeading: 'Workspace defaults',
    defaultsHint: 'Configure local recovery safety and optional AI assistant.',
    ecobotLabel: 'EcoBot AI Assistant (Optional)',
    ecobotDesc: 'Off by default. When enabled, it stays on across restarts until you turn it off.',
    ecobotOffBadge: 'Off (Default)',
    ecobotOnBadge: 'On',
    summaryTitle: 'Your setup summary',
    summaryLang: 'Language',
    summaryTheme: 'Theme',
    summarySize: 'Size',
    summaryEcoBot: 'EcoBot',
    footerNote: 'You can change any option anytime in Settings → General.',
    finish: 'Start designing',
  },
  whatsNew: {
    title: "What's New",
    installedEyebrow: 'Installed',
    updateEyebrow: 'Update available',
    loadingNotes: 'Loading release notes',
    runningTitle: "You're running EcoCore Design Studio",
    emptyNotes: 'Detailed changelog notes were not attached to this GitHub release yet. Check GitHub for build details — newer releases include commit highlights automatically.',
    refreshNotes: 'Refresh notes',
    installBtn: 'Download & install',
    retryBtn: 'Retry',
    launchedBtn: 'Installer launched',
  },
  updateBadge: {
    updateAvailable: 'Update available',
    changes: 'Changes',
    downloading: 'Downloading',
    launched: 'Installer launched — follow setup',
    updateFailed: 'Update failed',
  },
  startCenter: {
    newBtn: 'New',
    openBtn: 'Open',
    recentFiles: 'Recent files',
    emptyTitle: 'Nothing here yet',
    emptySubtitle: 'Create a new design or open an existing .studio file to get started.',
    gridView: 'Grid view',
    listView: 'List view',
    recoveryTitle: 'Unsaved recovery snapshot found',
    recoverBtn: 'Recover',
    discardBtn: 'Discard',
    loadingRecent: 'Loading recent projects…',
  },
  errorBoundary: {
    eyebrow: 'Unexpected error',
    title: 'Something went wrong in the workspace',
    desc: 'Your saved project files are safe on disk. Reload the studio or reset UI preferences to continue.',
    reloadBtn: 'Reload studio',
    resetUiBtn: 'Reset UI preferences',
    copyDetailsBtn: 'Copy error details',
    copiedBtn: 'Copied',
    detailsLabel: 'Technical details',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: 'Export',
    layers: 'Layers',
    assets: 'Assets',
  },
};

const FA: UiDictionary = {
  common: {
    close: 'بستن',
    cancel: 'انصراف',
    back: 'قبلی',
    next: 'ادامه',
    skip: 'رد شدن',
    retry: 'تلاش مجدد',
    done: 'انجام شد',
    gotIt: 'متوجه شدم',
    later: 'بعداً',
    version: 'نسخه',
    on: 'روشن',
    off: 'خاموش',
    openOnGitHub: 'مشاهده در گیت‌هاب',
    releasePage: 'صفحه‌ی ریلیز',
    loading: 'در حال بارگذاری…',
  },
  settings: {
    title: 'تنظیمات',
    subtitle: 'محیط EcoCore Design Studio را شخصی‌سازی کنید. تغییرات فوراً اعمال می‌شوند.',
    navGeneral: 'عمومی',
    navTheme: 'تم و ظاهر',
    navEditor: 'ویرایشگر',
    navMotion: 'موشن',
    navEcoBot: 'اکوبات',
    navShortcuts: 'میانبرها',
    navAbout: 'درباره برنامه',
    generalTitle: 'عمومی و زبان',
    generalHint: 'زبان برنامه، اندازه رابط کاربری، محل اعلان‌ها و تنظیمات شروع کار را انتخاب کنید.',
    languageTitle: 'زبان برنامه',
    languageDesc: 'زبان نمایش راه‌اندازی اولیه، دیالوگ‌ها، تنظیمات و صفحه‌ی شروع را انتخاب کنید.',
    densityLabel: 'اندازه و فشردگی رابط',
    densityDesc: 'برای صفحه‌نمایش‌های کوچک‌تر، فاصله‌ی کنترل‌ها را جمع‌وجورتر می‌کند.',
    densityDefault: 'استاندارد',
    densityCompact: 'فشرده',
    toastLabel: 'محل نمایش اعلان‌ها',
    toastDesc: 'انتخاب کنید پیام‌های وضعیت در کدام قسمت نمایش داده شوند.',
    toastLeft: 'چپ',
    toastCenter: 'وسط',
    toastRight: 'راست',
    autoSaveLabel: 'بازیابی خودکار محلی',
    autoSaveDesc: 'در حین کار یک نسخه‌ی بازیابی خودکار روی سیستم شما نگهداری می‌شود.',
    quickSetupLabel: 'پنل راه‌اندازی اولیه',
    quickSetupDesc: 'دوباره پنجره‌ی خوش‌آمدگویی را برای تنظیم زبان، تم و پیش‌فرض‌ها باز کنید.',
    quickSetupBtn: 'اجرای راه‌اندازی',
    resetDefaults: 'بازگردانی تنظیمات به پیش‌فرض',
    appearanceTitle: 'ظاهر برنامه',
    appearanceHint: 'رنگ‌پردازی پنل‌ها، منوها و دیالوگ‌ها. انتخاب شما بعد از بستن برنامه باقی می‌ماند.',
    canvasTitle: 'پس‌زمینه‌ی بوم',
    canvasHint: 'فضای پشت آرتبوردها. با راست‌کلیک روی فضای خالی بوم هم می‌توانید آن را عوض کنید.',
    interfaceTitle: 'رابط کاربری',
    editorTitle: 'بوم و ویرایش',
    editorHint: 'تنظیمات چسبندگی به پیکسل، خطوط راهنما و ذخیره‌ی خودکار محلی.',
    snapLabel: 'چسبندگی به شبکه‌ی پیکسلی',
    snapDesc: 'موقعیت و اندازه‌ی لایه‌ها هنگام جابه‌جایی روی پیکسل‌های دقیق قفل می‌شود.',
    guidesLabel: 'نمایش خطوط راهنمای هوشمند',
    guidesDesc: 'خطوط تراز و فاصله را هنگام حرکت دادن لایه‌ها نشان می‌دهد.',
    gridLabel: 'فاصله‌ی شبکه',
    gridDesc: 'واحد پایه برای جابه‌جایی دقیق و چسبندگی لایه‌ها.',
    motionTitle: 'اکوموشن و پخش Present',
    motionHint: 'واحد زمان و کیفیت رندر پخش را برای اجرای روان‌تر صفحه‌های سنگین تنظیم کنید.',
    presentQualityLabel: 'کیفیت رندر Present',
    presentQualityDesc: 'حالت خودکار وضوح را با اندازه‌ی صفحه تطبیق می‌دهد تا لگ تصاویر بزرگ از بین برود.',
    qualityAuto: 'خودکار',
    qualityHigh: 'بالا',
    qualityFast: 'سریع',
    fpsLabel: 'نرخ فریم تایم‌لاین',
    fpsDesc: 'سرعت پیش‌فرض پخش و فریم‌شماری در اکوموشن.',
    timeUnitLabel: 'واحد زمان تایم‌لاین',
    timeUnitDesc: 'قالب نمایش زمان برای کی‌فریم‌ها و مدت انیمیشن.',
    shortcutsTitle: 'میانبرهای صفحه‌کلید',
    shortcutsHint: 'راهنمای سریع در Design، EcoMotion، EcoFlow و Present.',
    shortcutsFilter: 'جست‌وجوی میانبر…',
    shortcutsEmpty: 'میانبری پیدا نشد',
    aboutTitle: 'درباره برنامه',
    aboutHint: 'یک استودیوی طراحی محلی — فایل‌های شما هیچ‌وقت از سیستم‌تان خارج نمی‌شوند.',
    aboutLine: 'ساخته‌شده با Tauri، React و TypeScript.',
    initialSetupBtn: 'راه‌اندازی اولیه',
    updatesTitle: 'به‌روزرسانی نرم‌افزار',
    whatsNewBtn: 'تغییرات نسخه',
    checkUpdatesBtn: 'بررسی آپدیت',
    checkingBtn: 'در حال بررسی…',
    upToDate: 'نسخه‌ی شما به‌روز است',
    releaseNotesBtn: 'یادداشت انتشار',
    webOnlyUpdates: 'آپدیت خودکار در نسخه‌ی دسکتاپ ویندوز فعال است.',
    updateAvailable: 'نسخه‌ی جدید موجود است',
    downloadInstall: 'دانلود و نصب',
    downloading: 'در حال دانلود',
    installerLaunched: 'نصاب اجرا شد — برای پایان، مراحل نصب را دنبال کنید.',
    installUpdate: 'نصب آپدیت',
    retryDownload: 'تلاش مجدد',
    openReleasePage: 'باز کردن صفحه‌ی ریلیز',
  },
  onboarding: {
    eyebrow: 'تنظیمات اولیه',
    welcome: 'به EcoCore Design Studio خوش آمدید',
    subtitle: 'در چند ثانیه زبان، تم، اندازه‌ی رابط کاربری و تنظیمات پایه را انتخاب کنید.',
    stepLanguage: 'زبان',
    stepAppearance: 'تم و اندازه',
    stepDefaults: 'پیش‌فرض‌ها',
    langHeading: 'زبان مورد نظر خود را انتخاب کنید',
    langHint: 'بلافاصله روی دیالوگ‌ها، تنظیمات و صفحه‌ی شروع اعمال می‌شود.',
    themeHeading: 'تم و اندازه‌ی رابط کاربری',
    themeHint: 'برای پیش‌نمایش زنده روی هر تم یا اندازه‌ای کلیک کنید.',
    previewTitle: 'پیش‌نمایش زنده',
    previewSample: 'محیط طراحی استودیو',
    previewLayer: 'کارت اصلی · چیدمان خودکار',
    previewReady: 'آماده‌ی طراحی',
    defaultsHeading: 'پیش‌فرض‌های محیط کار',
    defaultsHint: 'بازیابی خودکار محلی و دستیار اختیاری را مشخص کنید.',
    ecobotLabel: 'دستیار هوش مصنوعی اکوبات (اختیاری)',
    ecobotDesc: 'به‌طور پیش‌فرض خاموش است. اگر روشنش کنید، در اجراهای بعدی هم روشن می‌ماند.',
    ecobotOffBadge: 'خاموش (پیش‌فرض)',
    ecobotOnBadge: 'روشن',
    summaryTitle: 'خلاصه‌ی انتخاب‌های شما',
    summaryLang: 'زبان',
    summaryTheme: 'تم',
    summarySize: 'اندازه',
    summaryEcoBot: 'اکوبات',
    footerNote: 'هر زمان می‌توانید از Settings → General این تنظیمات را تغییر دهید.',
    finish: 'شروع طراحی',
  },
  whatsNew: {
    title: 'تغییرات نسخه',
    installedEyebrow: 'نصب‌شده',
    updateEyebrow: 'نسخه‌ی جدید آماده است',
    loadingNotes: 'در حال دریافت تغییرات نسخه',
    runningTitle: 'شما از EcoCore Design Studio استفاده می‌کنید',
    emptyNotes: 'متن تغییرات برای این ریلیز در گیت‌هاب ثبت نشده است. می‌توانید جزئیات را در گیت‌هاب ببینید — نسخه‌های جدید به‌صورت خودکار لیست تغییرات را دریافت می‌کنند.',
    refreshNotes: 'به‌روزرسانی یادداشت',
    installBtn: 'دانلود و نصب',
    retryBtn: 'تلاش مجدد',
    launchedBtn: 'نصاب اجرا شد',
  },
  updateBadge: {
    updateAvailable: 'آپدیت موجود است',
    changes: 'تغییرات',
    downloading: 'در حال دانلود',
    launched: 'نصاب اجرا شد — مراحل نصب را ادامه دهید',
    updateFailed: 'خطا در آپدیت',
  },
  startCenter: {
    newBtn: 'پروژه‌ی جدید',
    openBtn: 'باز کردن',
    recentFiles: 'فایل‌های اخیر',
    emptyTitle: 'هنوز پروژه‌ای ثبت نشده است',
    emptySubtitle: 'یک طرح جدید بسازید یا یک فایل .studio موجود را باز کنید.',
    gridView: 'نمایش شبکه‌ای',
    listView: 'نمایش لیستی',
    recoveryTitle: 'یک نسخه‌ی بازیابی ذخیره‌نشده پیدا شد',
    recoverBtn: 'بازیابی',
    discardBtn: 'حذف',
    loadingRecent: 'در حال بارگذاری پروژه‌های اخیر…',
  },
  errorBoundary: {
    eyebrow: 'خطای غیرمنتظره',
    title: 'در محیط کار مشکلی پیش آمد',
    desc: 'فایل‌های ذخیره‌شده‌ی شما روی سیستم کاملاً امن هستند. برای ادامه برنامه را دوباره بارگذاری کنید یا تنظیمات ظاهری را بازنشانی کنید.',
    reloadBtn: 'بارگذاری مجدد',
    resetUiBtn: 'بازنشانی تنظیمات رابط',
    copyDetailsBtn: 'کپی جزئیات خطا',
    copiedBtn: 'کپی شد',
    detailsLabel: 'جزئیات فنی',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: 'خروجی',
    layers: 'لایه‌ها',
    assets: 'فایل‌ها',
  },
};

const AR: UiDictionary = {
  common: {
    close: 'إغلاق',
    cancel: 'إلغاء',
    back: 'السابق',
    next: 'متابعة',
    skip: 'تخطي الآن',
    retry: 'إعادة المحاولة',
    done: 'تم',
    gotIt: 'حسناً',
    later: 'لاحقاً',
    version: 'الإصدار',
    on: 'مفعّل',
    off: 'متوقف',
    openOnGitHub: 'فتح على GitHub',
    releasePage: 'صفحة الإصدار',
    loading: 'جارٍ التحميل…',
  },
  settings: {
    title: 'الإعدادات',
    subtitle: 'خصّص EcoCore Design Studio. تُطبَّق التغييرات فوراً.',
    navGeneral: 'عام',
    navTheme: 'المظهر',
    navEditor: 'المحرر',
    navMotion: 'الحركة',
    navEcoBot: 'EcoBot',
    navShortcuts: 'الاختصارات',
    navAbout: 'حول البرنامج',
    generalTitle: 'عام واللغة',
    generalHint: 'اختر اللغة وحجم الواجهة وموضع الإشعارات وإعدادات البدء.',
    languageTitle: 'اللغة',
    languageDesc: 'اختر لغة العرض للإعداد الأولي والنوافذ والإعدادات وشاشة البداية.',
    densityLabel: 'كثافة الواجهة',
    densityDesc: 'تقليص المسافات في اللوحات لتناسب الشاشات الأصغر.',
    densityDefault: 'قياسي',
    densityCompact: 'مدمج',
    toastLabel: 'موضع الإشعارات',
    toastDesc: 'اختر مكان ظهور إشعارات الحالة فوق مساحة العمل.',
    toastLeft: 'يسار',
    toastCenter: 'وسط',
    toastRight: 'يمين',
    autoSaveLabel: 'الاستعادة التلقائية المحلية',
    autoSaveDesc: 'الاحتفاظ بلقطة استعادة تلقائية محلياً أثناء العمل.',
    quickSetupLabel: 'معالج الإعداد السريع',
    quickSetupDesc: 'أعد فتح لوحة الإعداد الأولي لتعديل اللغة والمظهر.',
    quickSetupBtn: 'فتح الإعداد',
    resetDefaults: 'استعادة الإعدادات الافتراضية',
    appearanceTitle: 'المظهر',
    appearanceHint: 'ألوان اللوحات والقوائم والنوافذ. يُحفظ اختيارك تلقائياً.',
    canvasTitle: 'خلفية اللوحة',
    canvasHint: 'الخلفية خلف لوحات الرسم.',
    interfaceTitle: 'الواجهة',
    editorTitle: 'اللوحة والتحرير',
    editorHint: 'إعدادات الالتصاق بالبكسل والأدلة الذكية والنسخ الاحتياطي المحلي.',
    snapLabel: 'الالتصاق بشبكة البكسل',
    snapDesc: 'الحفاظ على وضوح إحداثيات الطبقات وأحجامها أثناء السحب.',
    guidesLabel: 'إظهار الأدلة الذكية',
    guidesDesc: 'عرض خطوط المحاذاة والمسافات أثناء تحريك الطبقات.',
    gridLabel: 'تباعد الشبكة',
    gridDesc: 'الوحدة الأساسية للتحريك والالتصاق بالشبكة.',
    motionTitle: 'EcoMotion وجودة العرض',
    motionHint: 'اضبط وحدات الخط الزمني وجودة عرض Present لأداء أكثر سلاسة.',
    presentQualityLabel: 'جودة عرض Present',
    presentQualityDesc: 'تكيّف تلقائي للدقة لتقليل البطء في الشاشات الثقيلة.',
    qualityAuto: 'تلقائي',
    qualityHigh: 'عالية',
    qualityFast: 'سريعة',
    fpsLabel: 'معدل الإطارات',
    fpsDesc: 'معدل التشغيل الافتراضي في EcoMotion.',
    timeUnitLabel: 'وحدة الزمن',
    timeUnitDesc: 'صيغة عرض الوقت للإطارات المفتاحية والمدد.',
    shortcutsTitle: 'اختصارات لوحة المفاتيح',
    shortcutsHint: 'مرجع سريع لـ Design وEcoMotion وEcoFlow وPresent.',
    shortcutsFilter: 'تصفية الاختصارات…',
    shortcutsEmpty: 'لا توجد اختصارات مطابقة',
    aboutTitle: 'حول البرنامج',
    aboutHint: 'استوديو تصميم محلي — ملفاتك لا تغادر جهازك.',
    aboutLine: 'مبني باستخدام Tauri وReact وTypeScript.',
    initialSetupBtn: 'الإعداد الأولي',
    updatesTitle: 'تحديثات البرنامج',
    whatsNewBtn: 'ما الجديد',
    checkUpdatesBtn: 'التحقق من التحديثات',
    checkingBtn: 'جارٍ التحقق…',
    upToDate: 'أنت تستخدم أحدث إصدار',
    releaseNotesBtn: 'ملاحظات الإصدار',
    webOnlyUpdates: 'التحديثات التلقائية متاحة في تطبيق Windows.',
    updateAvailable: 'يتوفر تحديث جديد',
    downloadInstall: 'تنزيل وتثبيت',
    downloading: 'جارٍ التنزيل',
    installerLaunched: 'تم تشغيل المثبّت — أكمل خطوات التثبيت.',
    installUpdate: 'تثبيت التحديث',
    retryDownload: 'إعادة التنزيل',
    openReleasePage: 'فتح صفحة الإصدار',
  },
  onboarding: {
    eyebrow: 'إعداد سريع',
    welcome: 'مرحباً بك في EcoCore Design Studio',
    subtitle: 'اختر اللغة والمظهر وحجم الواجهة والإعدادات الأساسية في ثوانٍ.',
    stepLanguage: 'اللغة',
    stepAppearance: 'المظهر والحجم',
    stepDefaults: 'الافتراضيات',
    langHeading: 'اختر لغتك',
    langHint: 'تُطبَّق فوراً على النوافذ والإعدادات وشاشة البداية.',
    themeHeading: 'المظهر وحجم الواجهة',
    themeHint: 'انقر على أي مظهر أو كثافة للمعاينة المباشرة.',
    previewTitle: 'معاينة مباشرة',
    previewSample: 'مساحة عمل التصميم',
    previewLayer: 'بطاقة رئيسية · تخطيط تلقائي',
    previewReady: 'جاهز للتصميم',
    defaultsHeading: 'إعدادات مساحة العمل',
    defaultsHint: 'إدارة الاستعادة التلقائية والمساعد الاختياري.',
    ecobotLabel: 'مساعد EcoBot الذكي (اختياري)',
    ecobotDesc: 'متوقف افتراضياً. عند تفعيله يبقى مفعّلاً في الجلسات القادمة.',
    ecobotOffBadge: 'متوقف (افتراضي)',
    ecobotOnBadge: 'مفعّل',
    summaryTitle: 'ملخص إعداداتك',
    summaryLang: 'اللغة',
    summaryTheme: 'المظهر',
    summarySize: 'الحجم',
    summaryEcoBot: 'EcoBot',
    footerNote: 'يمكنك تغيير أي خيار لاحقاً من Settings → General.',
    finish: 'ابدأ التصميم',
  },
  whatsNew: {
    title: 'ما الجديد',
    installedEyebrow: 'مثبّت',
    updateEyebrow: 'تحديث متاح',
    loadingNotes: 'جارٍ تحميل ملاحظات الإصدار',
    runningTitle: 'أنت تستخدم EcoCore Design Studio',
    emptyNotes: 'لم تُرفَق ملاحظات تفصيلية بهذا الإصدار على GitHub بعد.',
    refreshNotes: 'تحديث الملاحظات',
    installBtn: 'تنزيل وتثبيت',
    retryBtn: 'إعادة المحاولة',
    launchedBtn: 'تم تشغيل المثبّت',
  },
  updateBadge: {
    updateAvailable: 'يتوفر تحديث',
    changes: 'التغييرات',
    downloading: 'جارٍ التنزيل',
    launched: 'تم تشغيل المثبّت — أكمل التثبيت',
    updateFailed: 'فشل التحديث',
  },
  startCenter: {
    newBtn: 'جديد',
    openBtn: 'فتح',
    recentFiles: 'الملفات الأخيرة',
    emptyTitle: 'لا توجد مشاريع حديثة بعد',
    emptySubtitle: 'أنشئ تصميماً جديداً أو افتح ملف .studio موجوداً.',
    gridView: 'عرض شبكي',
    listView: 'عرض قائمة',
    recoveryTitle: 'تم العثور على نسخة استعادة غير محفوظة',
    recoverBtn: 'استعادة',
    discardBtn: 'تجاهل',
    loadingRecent: 'جارٍ تحميل المشاريع الأخيرة…',
  },
  errorBoundary: {
    eyebrow: 'خطأ غير متوقع',
    title: 'حدث خطأ في مساحة العمل',
    desc: 'ملفات مشاريعك المحفوظة آمنة على القرص. أعد تحميل الاستوديو أو أعد ضبط إعدادات الواجهة.',
    reloadBtn: 'إعادة التحميل',
    resetUiBtn: 'إعادة ضبط الواجهة',
    copyDetailsBtn: 'نسخ تفاصيل الخطأ',
    copiedBtn: 'تم النسخ',
    detailsLabel: 'التفاصيل التقنية',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: 'تصدير',
    layers: 'الطبقات',
    assets: 'الأصول',
  },
};

const ZH: UiDictionary = {
  common: {
    close: '关闭',
    cancel: '取消',
    back: '上一步',
    next: '继续',
    skip: '暂时跳过',
    retry: '重试',
    done: '完成',
    gotIt: '知道了',
    later: '稍后',
    version: '版本',
    on: '开启',
    off: '关闭',
    openOnGitHub: '在 GitHub 上打开',
    releasePage: '发布页面',
    loading: '加载中…',
  },
  settings: {
    title: '设置',
    subtitle: '个性化您的 EcoCore Design Studio，更改立即生效。',
    navGeneral: '通用',
    navTheme: '主题',
    navEditor: '编辑器',
    navMotion: '动效',
    navEcoBot: 'EcoBot',
    navShortcuts: '快捷键',
    navAbout: '关于',
    generalTitle: '通用与语言',
    generalHint: '选择界面语言、尺寸密度、通知位置以及启动默认项。',
    languageTitle: '界面语言',
    languageDesc: '设置向导、对话框、设置面板及启动页的显示语言。',
    densityLabel: '界面密度',
    densityDesc: '在小屏幕笔记本上收紧面板与控件间距。',
    densityDefault: '标准',
    densityCompact: '紧凑',
    toastLabel: '通知位置',
    toastDesc: '选择状态提示在工作区中的显示位置。',
    toastLeft: '左下',
    toastCenter: '居中',
    toastRight: '右下',
    autoSaveLabel: '本地自动保存恢复',
    autoSaveDesc: '编辑时自动保存本地恢复快照，防止意外丢失。',
    quickSetupLabel: '快速设置向导',
    quickSetupDesc: '重新打开首次启动面板以调整语言、主题和默认设置。',
    quickSetupBtn: '打开向导',
    resetDefaults: '恢复默认偏好设置',
    appearanceTitle: '外观',
    appearanceHint: '面板、菜单与对话框的配色方案，重启后保持。',
    canvasTitle: '画布背景',
    canvasHint: '画板后方的背景颜色，也可右键空白画布切换。',
    interfaceTitle: '界面',
    editorTitle: '画布与编辑',
    editorHint: '配置像素对齐、智能参考线与自动本地备份。',
    snapLabel: '对齐像素网格',
    snapDesc: '拖动图层时保持坐标与尺寸在整数像素上清晰对齐。',
    guidesLabel: '显示智能参考线',
    guidesDesc: '移动图层时实时显示对齐与间距引导线。',
    gridLabel: '网格间距',
    gridDesc: '微调和吸附图层时的基础间距单位。',
    motionTitle: 'EcoMotion 与演示播放',
    motionHint: '调整时间轴单位和 Present 渲染质量以获得流畅体验。',
    presentQualityLabel: 'Present 渲染质量',
    presentQualityDesc: '自动模式会根据显示比例自适应分辨率，减少大图卡顿。',
    qualityAuto: '自动',
    qualityHigh: '高质量',
    qualityFast: '流畅',
    fpsLabel: '时间轴帧率',
    fpsDesc: 'EcoMotion 默认播放与逐帧步进速率。',
    timeUnitLabel: '时间轴单位',
    timeUnitDesc: '关键帧与时长的首选显示格式。',
    shortcutsTitle: '键盘快捷键',
    shortcutsHint: 'Design、EcoMotion、EcoFlow 与 Present 的快捷参考。',
    shortcutsFilter: '筛选快捷键…',
    shortcutsEmpty: '没有匹配的快捷键',
    aboutTitle: '关于',
    aboutHint: '本地优先的设计工作室 —— 您的文件始终留在本地设备。',
    aboutLine: '基于 Tauri、React 与 TypeScript 构建。',
    initialSetupBtn: '初始设置',
    updatesTitle: '软件更新',
    whatsNewBtn: '更新日志',
    checkUpdatesBtn: '检查更新',
    checkingBtn: '检查中…',
    upToDate: '已是最新版本',
    releaseNotesBtn: '发行说明',
    webOnlyUpdates: '自动更新仅在 Windows 桌面版中可用。',
    updateAvailable: '发现新版本',
    downloadInstall: '下载并安装',
    downloading: '正在下载',
    installerLaunched: '安装程序已启动 —— 请按提示完成更新。',
    installUpdate: '安装更新',
    retryDownload: '重新下载',
    openReleasePage: '打开发布页',
  },
  onboarding: {
    eyebrow: '快速设置',
    welcome: '欢迎使用 EcoCore Design Studio',
    subtitle: '只需几秒钟配置语言、主题、界面尺寸和默认项。',
    stepLanguage: '语言',
    stepAppearance: '主题与尺寸',
    stepDefaults: '默认设置',
    langHeading: '选择您的语言',
    langHint: '立即应用于设置、对话框与启动页面。',
    themeHeading: '主题与界面尺寸',
    themeHint: '点击任意主题或密度即可实时预览。',
    previewTitle: '实时预览',
    previewSample: '设计工作室',
    previewLayer: '主视觉卡片 · 自动布局',
    previewReady: '准备就绪',
    defaultsHeading: '工作区默认设置',
    defaultsHint: '配置本地恢复安全与可选 AI 助手。',
    ecobotLabel: 'EcoBot AI 助手（可选）',
    ecobotDesc: '默认关闭。开启后在下次启动时也会保持开启。',
    ecobotOffBadge: '关闭（默认）',
    ecobotOnBadge: '已开启',
    summaryTitle: '设置摘要',
    summaryLang: '语言',
    summaryTheme: '主题',
    summarySize: '尺寸',
    summaryEcoBot: 'EcoBot',
    footerNote: '您随时可以在 Settings → General 中修改这些选项。',
    finish: '开始设计',
  },
  whatsNew: {
    title: '更新内容',
    installedEyebrow: '已安装',
    updateEyebrow: '有可用更新',
    loadingNotes: '正在加载更新说明',
    runningTitle: '您正在使用 EcoCore Design Studio',
    emptyNotes: '此 GitHub 版本尚未附带详细更新说明。',
    refreshNotes: '刷新说明',
    installBtn: '下载并安装',
    retryBtn: '重试',
    launchedBtn: '安装程序已启动',
  },
  updateBadge: {
    updateAvailable: '有新版本',
    changes: '更新内容',
    downloading: '正在下载',
    launched: '安装程序已启动 —— 请继续安装',
    updateFailed: '更新失败',
  },
  startCenter: {
    newBtn: '新建',
    openBtn: '打开',
    recentFiles: '最近文件',
    emptyTitle: '暂无最近项目',
    emptySubtitle: '新建设计或打开现有的 .studio 文件开始创作。',
    gridView: '网格视图',
    listView: '列表视图',
    recoveryTitle: '发现未保存的恢复快照',
    recoverBtn: '恢复',
    discardBtn: '丢弃',
    loadingRecent: '正在加载最近项目…',
  },
  errorBoundary: {
    eyebrow: '意外错误',
    title: '工作区出现异常',
    desc: '您已保存的项目文件非常安全。请重新加载工作室或重置界面偏好设置以继续。',
    reloadBtn: '重新加载',
    resetUiBtn: '重置界面设置',
    copyDetailsBtn: '复制错误详情',
    copiedBtn: '已复制',
    detailsLabel: '技术详情',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: '导出',
    layers: '图层',
    assets: '资源',
  },
};

const KO: UiDictionary = {
  common: {
    close: '닫기',
    cancel: '취소',
    back: '이전',
    next: '계속',
    skip: '나중에 하기',
    retry: '다시 시도',
    done: '완료',
    gotIt: '확인',
    later: '나중에',
    version: '버전',
    on: '켜짐',
    off: '꺼짐',
    openOnGitHub: 'GitHub에서 열기',
    releasePage: '릴리스 페이지',
    loading: '불러오는 중…',
  },
  settings: {
    title: '설정',
    subtitle: 'EcoCore Design Studio를 나에게 맞게 설정하세요. 변경 사항은 즉시 적용됩니다.',
    navGeneral: '일반',
    navTheme: '테마',
    navEditor: '편집기',
    navMotion: '모션',
    navEcoBot: 'EcoBot',
    navShortcuts: '단축키',
    navAbout: '정보',
    generalTitle: '일반 및 언어',
    generalHint: '언어, 인터페이스 크기, 알림 위치 및 시작 기본값을 선택하세요.',
    languageTitle: '언어',
    languageDesc: '초기 설정, 대화 상자, 설정 및 시작 화면의 표시 언어를 선택합니다.',
    densityLabel: '인터페이스 밀도',
    densityDesc: '작은 노트북 화면에 맞게 패널과 컨트롤 간격을 줄입니다.',
    densityDefault: '기본',
    densityCompact: '컴팩트',
    toastLabel: '알림 위치',
    toastDesc: '작업 공간 위 상태 알림의 표시 위치를 선택합니다.',
    toastLeft: '왼쪽',
    toastCenter: '가운데',
    toastRight: '오른쪽',
    autoSaveLabel: '로컬 자동 저장 복구',
    autoSaveDesc: '작업 중 로컬 복구 스냅샷을 자동으로 유지합니다.',
    quickSetupLabel: '빠른 설정 마법사',
    quickSetupDesc: '언어, 테마 및 기본값을 다시 조정할 수 있도록 초기 설정을 엽니다.',
    quickSetupBtn: '설정 열기',
    resetDefaults: '환경설정 초기화',
    appearanceTitle: '외관',
    appearanceHint: '패널, 메뉴 및 대화 상자의 색상 테마입니다.',
    canvasTitle: '캔버스 배경',
    canvasHint: '아트보드 뒤 배경색입니다. 빈 캔버스 우클릭으로도 바꿀 수 있습니다.',
    interfaceTitle: '인터페이스',
    editorTitle: '캔버스 및 편집',
    editorHint: '픽셀 스냅, 스마트 가이드 및 자동 백업을 설정합니다.',
    snapLabel: '픽셀 그리드 스냅',
    snapDesc: '드래그 시 레이어 좌표와 크기를 정수 픽셀에 맞춥니다.',
    guidesLabel: '스마트 가이드 표시',
    guidesDesc: '레이어 이동 시 정렬 및 간격 가이드를 표시합니다.',
    gridLabel: '그리드 간격',
    gridDesc: '레이어 이동과 스냅에 사용하는 기본 단위입니다.',
    motionTitle: 'EcoMotion 및 Present 재생',
    motionHint: '이미지 많은 화면에서도 부드럽게 재생되도록 품질과 단위를 조정합니다.',
    presentQualityLabel: 'Present 렌더 품질',
    presentQualityDesc: '자동 모드는 화면 배율에 맞춰 해상도를 조절해 지연을 줄입니다.',
    qualityAuto: '자동',
    qualityHigh: '높음',
    qualityFast: '빠름',
    fpsLabel: '타임라인 프레임 레이트',
    fpsDesc: 'EcoMotion 기본 재생 속도입니다.',
    timeUnitLabel: '타임라인 시간 단위',
    timeUnitDesc: '키프레임 및 길이의 표시 형식입니다.',
    shortcutsTitle: '키보드 단축키',
    shortcutsHint: 'Design, EcoMotion, EcoFlow 및 Present 빠른 참고표입니다.',
    shortcutsFilter: '단축키 검색…',
    shortcutsEmpty: '일치하는 단축키가 없습니다',
    aboutTitle: '정보',
    aboutHint: '로컬 우선 디자인 스튜디오 — 문서는 기기 밖으로 나가지 않습니다.',
    aboutLine: 'Tauri, React, TypeScript로 제작되었습니다.',
    initialSetupBtn: '초기 설정',
    updatesTitle: '소프트웨어 업데이트',
    whatsNewBtn: '새 기능',
    checkUpdatesBtn: '업데이트 확인',
    checkingBtn: '확인 중…',
    upToDate: '최신 버전입니다',
    releaseNotesBtn: '릴리스 노트',
    webOnlyUpdates: '자동 업데이트는 Windows 데스크톱 앱에서 사용할 수 있습니다.',
    updateAvailable: '업데이트 가능',
    downloadInstall: '다운로드 및 설치',
    downloading: '다운로드 중',
    installerLaunched: '설치 프로그램이 실행되었습니다 — 안내에 따라 완료하세요.',
    installUpdate: '업데이트 설치',
    retryDownload: '다시 다운로드',
    openReleasePage: '릴리스 페이지 열기',
  },
  onboarding: {
    eyebrow: '빠른 설정',
    welcome: 'EcoCore Design Studio에 오신 것을 환영합니다',
    subtitle: '언어, 테마, 화면 크기 및 기본값을 몇 초 만에 설정하세요.',
    stepLanguage: '언어',
    stepAppearance: '테마 및 크기',
    stepDefaults: '기본값',
    langHeading: '언어를 선택하세요',
    langHint: '대화 상자, 설정, 시작 화면에 즉시 적용됩니다.',
    themeHeading: '테마 및 인터페이스 크기',
    themeHint: '테마나 밀도를 눌러 실시간으로 미리 보세요.',
    previewTitle: '실시간 미리보기',
    previewSample: '디자인 스튜디오 작업 공간',
    previewLayer: '히어로 카드 · 자동 레이아웃',
    previewReady: '디자인 준비 완료',
    defaultsHeading: '작업 공간 기본값',
    defaultsHint: '로컬 복구 기능과 선택형 AI 도우미를 설정하세요.',
    ecobotLabel: 'EcoBot AI 도우미 (선택 사항)',
    ecobotDesc: '기본적으로 꺼져 있습니다. 켜면 다음 실행에도 켜진 상태로 유지됩니다.',
    ecobotOffBadge: '꺼짐 (기본값)',
    ecobotOnBadge: '켜짐',
    summaryTitle: '설정 요약',
    summaryLang: '언어',
    summaryTheme: '테마',
    summarySize: '크기',
    summaryEcoBot: 'EcoBot',
    footerNote: '언제든지 Settings → General에서 변경할 수 있습니다.',
    finish: '디자인 시작',
  },
  whatsNew: {
    title: '새 기능',
    installedEyebrow: '설치됨',
    updateEyebrow: '업데이트 가능',
    loadingNotes: '릴리스 노트 불러오는 중',
    runningTitle: 'EcoCore Design Studio 사용 중',
    emptyNotes: '이 GitHub 릴리스에는 아직 상세 변경 내역이 없습니다.',
    refreshNotes: '노트 새로고침',
    installBtn: '다운로드 및 설치',
    retryBtn: '다시 시도',
    launchedBtn: '설치 프로그램 실행됨',
  },
  updateBadge: {
    updateAvailable: '업데이트 가능',
    changes: '변경 내역',
    downloading: '다운로드 중',
    launched: '설치 프로그램 실행됨 — 설치를 완료하세요',
    updateFailed: '업데이트 실패',
  },
  startCenter: {
    newBtn: '새 프로젝트',
    openBtn: '열기',
    recentFiles: '최근 파일',
    emptyTitle: '최근 프로젝트가 없습니다',
    emptySubtitle: '새 디자인을 만들거나 기존 .studio 파일을 열어 시작하세요.',
    gridView: '그리드 보기',
    listView: '목록 보기',
    recoveryTitle: '저장되지 않은 복구 스냅샷을 찾았습니다',
    recoverBtn: '복구',
    discardBtn: '삭제',
    loadingRecent: '최근 프로젝트 불러오는 중…',
  },
  errorBoundary: {
    eyebrow: '예기치 않은 오류',
    title: '작업 공간에서 문제가 발생했습니다',
    desc: '저장된 프로젝트 파일은 안전합니다. 다시 로드하거나 UI 설정을 초기화해 계속하세요.',
    reloadBtn: '다시 로드',
    resetUiBtn: 'UI 설정 초기화',
    copyDetailsBtn: '오류 세부정보 복사',
    copiedBtn: '복사됨',
    detailsLabel: '기술 정보',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: '내보내기',
    layers: '레이어',
    assets: '에셋',
  },
};

const RU: UiDictionary = {
  common: {
    close: 'Закрыть',
    cancel: 'Отмена',
    back: 'Назад',
    next: 'Далее',
    skip: 'Пропустить',
    retry: 'Повторить',
    done: 'Готово',
    gotIt: 'Понятно',
    later: 'Позже',
    version: 'Версия',
    on: 'Вкл',
    off: 'Выкл',
    openOnGitHub: 'Открыть на GitHub',
    releasePage: 'Страница релиза',
    loading: 'Загрузка…',
  },
  settings: {
    title: 'Настройки',
    subtitle: 'Настройте EcoCore Design Studio. Изменения применяются мгновенно.',
    navGeneral: 'Общие',
    navTheme: 'Тема',
    navEditor: 'Редактор',
    navMotion: 'Анимация',
    navEcoBot: 'EcoBot',
    navShortcuts: 'Клавиши',
    navAbout: 'О программе',
    generalTitle: 'Общие и язык',
    generalHint: 'Выберите язык, размер интерфейса, положение уведомлений и параметры запуска.',
    languageTitle: 'Язык',
    languageDesc: 'Язык отображения мастера настройки, диалогов, параметров и стартового экрана.',
    densityLabel: 'Плотность интерфейса',
    densityDesc: 'Более компактные отступы для небольших экранов ноутбуков.',
    densityDefault: 'Стандарт',
    densityCompact: 'Компактный',
    toastLabel: 'Положение уведомлений',
    toastDesc: 'Выберите, где отображаются сообщения о статусе.',
    toastLeft: 'Слева',
    toastCenter: 'По центру',
    toastRight: 'Справа',
    autoSaveLabel: 'Локальное автовосстановление',
    autoSaveDesc: 'Автоматически сохранять локальный снимок восстановления во время работы.',
    quickSetupLabel: 'Мастер быстрой настройки',
    quickSetupDesc: 'Повторно открыть окно первичной настройки языка, темы и параметров.',
    quickSetupBtn: 'Открыть мастер',
    resetDefaults: 'Сбросить настройки по умолчанию',
    appearanceTitle: 'Внешний вид',
    appearanceHint: 'Цвета панелей, меню и диалогов. Выбор сохраняется между запусками.',
    canvasTitle: 'Фон холста',
    canvasHint: 'Фон за артбордами. Также можно менять правым кликом по пустому месту.',
    interfaceTitle: 'Интерфейс',
    editorTitle: 'Холст и редактирование',
    editorHint: 'Настройка привязки к пикселям, направляющих и локальных резервных копий.',
    snapLabel: 'Привязка к пиксельной сетке',
    snapDesc: 'Удерживать координаты и размеры слоёв на целых пикселях.',
    guidesLabel: 'Умные направляющие',
    guidesDesc: 'Показывать линии выравнивания и отступов при перемещении слоёв.',
    gridLabel: 'Шаг сетки',
    gridDesc: 'Базовый шаг для сдвига и привязки слоёв.',
    motionTitle: 'EcoMotion и воспроизведение Present',
    motionHint: 'Настройте единицы таймлайна и качество рендера для плавного просмотра.',
    presentQualityLabel: 'Качество рендера Present',
    presentQualityDesc: 'Автоматическая адаптация разрешения для тяжёлых экранов с изображениями.',
    qualityAuto: 'Авто',
    qualityHigh: 'Высокое',
    qualityFast: 'Быстрое',
    fpsLabel: 'Частота кадров таймлайна',
    fpsDesc: 'Частота воспроизведения по умолчанию в EcoMotion.',
    timeUnitLabel: 'Единица времени',
    timeUnitDesc: 'Формат отображения времени для ключевых кадров и длительности.',
    shortcutsTitle: 'Сочетания клавиш',
    shortcutsHint: 'Краткая справка по Design, EcoMotion, EcoFlow и Present.',
    shortcutsFilter: 'Фильтр клавиш…',
    shortcutsEmpty: 'Совпадений не найдено',
    aboutTitle: 'О программе',
    aboutHint: 'Локальная студия дизайна — ваши файлы остаются на вашем устройстве.',
    aboutLine: 'Создано на Tauri, React и TypeScript.',
    initialSetupBtn: 'Настройка',
    updatesTitle: 'Обновления программы',
    whatsNewBtn: 'Что нового',
    checkUpdatesBtn: 'Проверить обновления',
    checkingBtn: 'Проверка…',
    upToDate: 'У вас последняя версия',
    releaseNotesBtn: 'Список изменений',
    webOnlyUpdates: 'Автообновление доступно в приложении для Windows.',
    updateAvailable: 'Доступно обновление',
    downloadInstall: 'Скачать и установить',
    downloading: 'Загрузка',
    installerLaunched: 'Установщик запущен — следуйте инструкциям на экране.',
    installUpdate: 'Установить обновление',
    retryDownload: 'Повторить загрузку',
    openReleasePage: 'Открыть страницу релиза',
  },
  onboarding: {
    eyebrow: 'Быстрая настройка',
    welcome: 'Добро пожаловать в EcoCore Design Studio',
    subtitle: 'Выберите язык, тему, размер интерфейса и базовые параметры за пару секунд.',
    stepLanguage: 'Язык',
    stepAppearance: 'Тема и размер',
    stepDefaults: 'По умолчанию',
    langHeading: 'Выберите язык',
    langHint: 'Применяется сразу к диалогам, настройкам и стартовому экрану.',
    themeHeading: 'Тема и размер интерфейса',
    themeHint: 'Нажмите на любую тему или плотность для предпросмотра.',
    previewTitle: 'Предпросмотр',
    previewSample: 'Рабочая область студии',
    previewLayer: 'Главный блок · Автомакет',
    previewReady: 'Готово к работе',
    defaultsHeading: 'Параметры по умолчанию',
    defaultsHint: 'Настройте локальное восстановление и опционального ИИ-помощника.',
    ecobotLabel: 'ИИ-помощник EcoBot (опционально)',
    ecobotDesc: 'Выключен по умолчанию. Если включить, останется включённым при следующих запусках.',
    ecobotOffBadge: 'Выкл (по умолчанию)',
    ecobotOnBadge: 'Вкл',
    summaryTitle: 'Сводка настроек',
    summaryLang: 'Язык',
    summaryTheme: 'Тема',
    summarySize: 'Размер',
    summaryEcoBot: 'EcoBot',
    footerNote: 'Любой параметр можно изменить в Settings → General.',
    finish: 'Начать работу',
  },
  whatsNew: {
    title: 'Что нового',
    installedEyebrow: 'Установлено',
    updateEyebrow: 'Доступно обновление',
    loadingNotes: 'Загрузка списка изменений',
    runningTitle: 'Вы используете EcoCore Design Studio',
    emptyNotes: 'К этому релизу на GitHub пока не прикреплён подробный список изменений.',
    refreshNotes: 'Обновить',
    installBtn: 'Скачать и установить',
    retryBtn: 'Повторить',
    launchedBtn: 'Установщик запущен',
  },
  updateBadge: {
    updateAvailable: 'Доступно обновление',
    changes: 'Изменения',
    downloading: 'Загрузка',
    launched: 'Установщик запущен — завершите установку',
    updateFailed: 'Ошибка обновления',
  },
  startCenter: {
    newBtn: 'Создать',
    openBtn: 'Открыть',
    recentFiles: 'Недавние файлы',
    emptyTitle: 'Недавних проектов пока нет',
    emptySubtitle: 'Создайте новый проект или откройте существующий файл .studio.',
    gridView: 'Сетка',
    listView: 'Список',
    recoveryTitle: 'Найден несохранённый снимок восстановления',
    recoverBtn: 'Восстановить',
    discardBtn: 'Удалить',
    loadingRecent: 'Загрузка недавних проектов…',
  },
  errorBoundary: {
    eyebrow: 'Неожиданная ошибка',
    title: 'В рабочей области произошёл сбой',
    desc: 'Сохранённые файлы проектов в безопасности. Перезагрузите студию или сбросьте настройки интерфейса.',
    reloadBtn: 'Перезагрузить',
    resetUiBtn: 'Сбросить настройки UI',
    copyDetailsBtn: 'Копировать детали',
    copiedBtn: 'Скопировано',
    detailsLabel: 'Технические подробности',
  },
  editorChrome: {
    design: 'Design',
    motion: 'EcoMotion',
    flow: 'EcoFlow',
    code: 'Code',
    present: 'Present',
    exportBtn: 'Экспорт',
    layers: 'Слои',
    assets: 'Ресурсы',
  },
};

export const UI_DICTIONARIES: Readonly<Record<AppLanguage, UiDictionary>> = {
  en: EN,
  fa: FA,
  ar: AR,
  zh: ZH,
  ko: KO,
  ru: RU,
};

export function getDictionary(language: AppLanguage): UiDictionary {
  return UI_DICTIONARIES[language] ?? EN;
}

export function getLanguageSpec(language: AppLanguage): AppLanguageSpec {
  return APP_LANGUAGES.find((item) => item.id === language) ?? APP_LANGUAGES[0]!;
}

export function useI18n(): {
  readonly language: AppLanguage;
  readonly isRtl: boolean;
  readonly dir: 'ltr' | 'rtl';
  readonly t: UiDictionary;
} {
  const [prefs] = useStudioPreferences();
  const isRtl = isRtlLanguage(prefs.language);
  return {
    language: prefs.language,
    isRtl,
    dir: isRtl ? 'rtl' : 'ltr',
    t: getDictionary(prefs.language),
  };
}
