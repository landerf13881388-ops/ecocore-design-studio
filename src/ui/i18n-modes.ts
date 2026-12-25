import { isRtlLanguage, useStudioPreferences, type AppLanguage } from './studio-preferences';

export interface ModesCopy {
  // Side panel tabs (Design & EcoMotion)
  readonly tabLayers: string;
  readonly tabAssets: string;
  readonly tabMotion: string;
  readonly tabInspector: string;
  readonly collapseSidebar: string;

  // TopBar workspace tab tooltips
  readonly modeDesignTitle: string;
  readonly modeEcoMotionTitle: string;
  readonly modeEcoFlowTitle: string;
  readonly modeEcoCodeTitle: string;

  // EcoMotion Left Panel
  readonly emComposition: string;
  readonly emNoArtboard: string;
  readonly emArtboard: string;
  readonly emLayer: string;
  readonly emClips: string;
  readonly emNewClip: string;
  readonly emInitEmpty: string;
  readonly emInitBtn: string;
  readonly emClipBehavior: string;
  readonly emTrigger: string;
  readonly emPlayback: string;
  readonly emDuration: string;
  readonly emHitTarget: string;
  readonly emHitTargetAuto: string;
  readonly emEmptyLayers: string;
  readonly emSwitchDesign: string;
  readonly emLayersInComp: string;
  readonly emTimelineHint: string;
  readonly emTriggerClick: string;
  readonly emTriggerHover: string;
  readonly emTriggerPress: string;
  readonly emTriggerAuto: string;
  readonly emModeToggle: string;
  readonly emModeOnce: string;
  readonly emModeLoop: string;
  readonly emModePingPong: string;
  readonly emTplClickToggle: string;
  readonly emTplPageEntrance: string;
  readonly emTplAmbientLoop: string;
  readonly emTplHoverState: string;
  readonly emTplPressState: string;

  // EcoMotion Dock
  readonly emKeys: string;
  readonly emGraph: string;
  readonly emAllClips: string;
  readonly emKeyframe: string;
  readonly emKeyPrefix: string;
  readonly emAutoKey: string;
  readonly emPlayTitle: string;
  readonly emPauseTitle: string;
  readonly emLoopTitle: string;
  readonly emKeyActiveChannels: string;
  readonly emTrimUnused: string;

  // EcoMotion Inspector
  readonly emLayersSelected: string;
  readonly emMultiSelect: string;
  readonly emNotAnimated: string;
  readonly emClear: string;
  readonly emKeyTransform: string;
  readonly emMotionPresets: string;
  readonly emCurveGraph: string;
  readonly emPresetHintLayer: string;
  readonly emPresetHintEmpty: string;
  readonly emStagger: string;
  readonly emTransform: string;
  readonly emDragScrub: string;
  readonly emMaterial: string;
  readonly emActiveFx: string;
  readonly emActiveCount: string;

  // EcoFlow
  readonly efEmptyTitle: string;
  readonly efEmptyCopy: string;
  readonly efAddPresentOutput: string;
  readonly efBrowseNodes: string;
  readonly efAddPrefix: string;
  readonly efAddNode: string;
  readonly efAutoLayout: string;
  readonly efAutoGroup: string;
  readonly efGroupCount: string;
  readonly efFitGraph: string;
  readonly efSavedMotionAssets: string;
  readonly efSavedAssetsEmpty: string;
  readonly efSearchPlaceholder: string;
  readonly efConnectPlaceholder: string;
  readonly efCompatibleWith: string;
  readonly efOutput: string;
  readonly efInput: string;
  readonly efNoMatchingNodes: string;
  readonly efCatEvents: string;
  readonly efCatAppearance: string;
  readonly efCatLogic: string;
  readonly efCatNavigation: string;
  readonly efCatPreview: string;
  readonly efPickArtboard: string;
  readonly efPickTarget: string;
  readonly efPickLayer: string;
  readonly efPickText: string;
  readonly efSourceMissing: string;
  readonly efLoopGuard: string;
  readonly efShow: string;
  readonly efTest: string;
  readonly efFire: string;

  // EcoCode
  readonly cwSyncToDesign: string;
  readonly cwSyncing: string;
  readonly cwReset: string;
  readonly cwOptionsTitle: string;
  readonly cwDesignTokens: string;
  readonly cwMotionKeyframes: string;
  readonly cwWordWrap: string;
  readonly cwSyncCodeToDesign: string;
  readonly cwImportNewArtboard: string;
  readonly cwResetAllEdits: string;
  readonly cwExport: string;
  readonly cwLayersCount: string;
  readonly cwMotionCount: string;
  readonly cwLinesCount: string;
  readonly cwEditedSynced: string;
  readonly cwSyncedWithDesign: string;
  readonly cwAllArtboards: string;
  readonly cwFit: string;
  readonly cwEmptyTitle: string;
  readonly cwEmptyCopy: string;
  readonly cwBackToDesign: string;
  readonly cwToggleFiles: string;
  readonly cwCopyFile: string;
  readonly cwCopied: string;
  readonly cwReloadPreview: string;
}

const EN_MODES: ModesCopy = {
  tabLayers: 'Layers',
  tabAssets: 'Assets',
  tabMotion: 'Motion',
  tabInspector: 'Inspector',
  collapseSidebar: 'Collapse sidebar',
  modeDesignTitle: 'Design canvas & layout',
  modeEcoMotionTitle: 'Keyframes & motion studio',
  modeEcoFlowTitle: 'Interactive logic & flows',
  modeEcoCodeTitle: 'Generated code & live preview',

  emComposition: 'Composition',
  emNoArtboard: 'No artboard available',
  emArtboard: 'Artboard',
  emLayer: 'Layer',
  emClips: 'Clips',
  emNewClip: 'New Clip',
  emInitEmpty: 'Start a non-destructive motion timeline for this composition.',
  emInitBtn: 'Initialize EcoMotion',
  emClipBehavior: 'Clip Behavior',
  emTrigger: 'Trigger',
  emPlayback: 'Playback',
  emDuration: 'Duration',
  emHitTarget: 'Hit Target',
  emHitTargetAuto: 'Auto (Animated layers)',
  emEmptyLayers: 'No layers on this artboard yet. Switch to Design to draw shapes, then animate them in the timeline.',
  emSwitchDesign: 'Switch to Design',
  emLayersInComp: 'layers in composition',
  emTimelineHint: 'Manage timing, bars & switches in Timeline',
  emTriggerClick: 'Click',
  emTriggerHover: 'Hover',
  emTriggerPress: 'Press',
  emTriggerAuto: 'Auto',
  emModeToggle: 'Toggle',
  emModeOnce: 'Once',
  emModeLoop: 'Loop',
  emModePingPong: 'Ping-Pong',
  emTplClickToggle: 'Click Toggle',
  emTplPageEntrance: 'Page Entrance',
  emTplAmbientLoop: 'Ambient Loop',
  emTplHoverState: 'Hover State',
  emTplPressState: 'Press State',

  emKeys: 'Keys',
  emGraph: 'Graph',
  emAllClips: 'All',
  emKeyframe: 'Keyframe',
  emKeyPrefix: 'Key',
  emAutoKey: 'Auto-Key',
  emPlayTitle: 'Play active clip (Space)',
  emPauseTitle: 'Pause (Space)',
  emLoopTitle: 'Loop preview',
  emKeyActiveChannels: 'Key active channels',
  emTrimUnused: 'Trim unused channels',

  emLayersSelected: 'Layers',
  emMultiSelect: 'Multi-select',
  emNotAnimated: 'Not animated',
  emClear: 'Clear',
  emKeyTransform: 'Key Transform',
  emMotionPresets: 'Motion Presets',
  emCurveGraph: 'Curve Graph →',
  emPresetHintLayer: 'Click to apply · Drag onto timeline or layer to place',
  emPresetHintEmpty: 'Drag any preset onto a layer or timeline lane to place',
  emStagger: 'Stagger',
  emTransform: 'Transform',
  emDragScrub: 'Drag labels to scrub',
  emMaterial: 'Material & Appearance',
  emActiveFx: 'Active Preset FX',
  emActiveCount: 'active',

  efEmptyTitle: 'EcoFlow Interactive Canvas',
  efEmptyCopy: 'Right-click anywhere or press Shift+A to add Artboards, EcoMotion Assets, Transform & Style, Logic, Math, Timers, and Present Output.',
  efAddPresentOutput: 'Add Present Output',
  efBrowseNodes: 'Browse Nodes…',
  efAddPrefix: 'Add',
  efAddNode: 'Add Node',
  efAutoLayout: 'Auto Layout',
  efAutoGroup: 'Auto-Group',
  efGroupCount: 'Group',
  efFitGraph: 'Fit graph to view',
  efSavedMotionAssets: 'Saved Motion Assets',
  efSavedAssetsEmpty: 'Right-click any animated element or clip in EcoMotion and choose Add to Motion Assets to store it here.',
  efSearchPlaceholder: 'Search artboards, assets & nodes…',
  efConnectPlaceholder: 'Connect',
  efCompatibleWith: 'Compatible with',
  efOutput: 'output',
  efInput: 'input',
  efNoMatchingNodes: 'No matching nodes found.',
  efCatEvents: 'Events',
  efCatAppearance: 'Transform & Style',
  efCatLogic: 'Logic, Math & Time',
  efCatNavigation: 'Navigation',
  efCatPreview: 'Output',
  efPickArtboard: 'Pick artboard',
  efPickTarget: 'Pick target',
  efPickLayer: 'Pick layer',
  efPickText: 'Pick text',
  efSourceMissing: 'Source missing',
  efLoopGuard: 'Loop Guard triggered',
  efShow: 'Show',
  efTest: 'Test',
  efFire: 'Fire',

  cwSyncToDesign: 'Sync to Design',
  cwSyncing: 'Syncing…',
  cwReset: 'Reset',
  cwOptionsTitle: 'EcoCode Options',
  cwDesignTokens: 'CSS Design Tokens',
  cwMotionKeyframes: 'EcoMotion Keyframes',
  cwWordWrap: 'Word Wrap',
  cwSyncCodeToDesign: 'Sync code to Design',
  cwImportNewArtboard: 'Import as new Artboard',
  cwResetAllEdits: 'Reset all edits',
  cwExport: 'Export',
  cwLayersCount: 'layers',
  cwMotionCount: 'motion',
  cwLinesCount: 'lines',
  cwEditedSynced: 'Edited · Live preview synced',
  cwSyncedWithDesign: 'Synced with Design',
  cwAllArtboards: 'All Artboards',
  cwFit: 'Fit',
  cwEmptyTitle: 'No artboards yet',
  cwEmptyCopy: 'Create an artboard in Design, or edit code directly in EcoCode to see it rendered live here.',
  cwBackToDesign: 'Back to Design',
  cwToggleFiles: 'Toggle project files',
  cwCopyFile: 'Copy current file',
  cwCopied: 'Copied!',
  cwReloadPreview: 'Reload preview',
};

const FA_MODES: ModesCopy = {
  tabLayers: 'لایه‌ها',
  tabAssets: 'دارایی‌ها',
  tabMotion: 'حرکت',
  tabInspector: 'بازرس',
  collapseSidebar: 'بستن پنل کناری',
  modeDesignTitle: 'بوم طراحی و چیدمان',
  modeEcoMotionTitle: 'استودیوی انیمیشن و کی‌فریم',
  modeEcoFlowTitle: 'منطق تعاملی و فلوها',
  modeEcoCodeTitle: 'کد تولیدشده و پیش‌نمایش زنده',

  emComposition: 'کامپوزیشن',
  emNoArtboard: 'آرتبوردی موجود نیست',
  emArtboard: 'آرتبورد',
  emLayer: 'لایه',
  emClips: 'کلیپ‌ها',
  emNewClip: 'کلیپ جدید',
  emInitEmpty: 'یک تایم‌لاین انیمیشن غیرمخرب برای این کامپوزیشن شروع کنید.',
  emInitBtn: 'راه‌اندازی EcoMotion',
  emClipBehavior: 'رفتار کلیپ',
  emTrigger: 'رویداد (Trigger)',
  emPlayback: 'نحوه‌ی پخش',
  emDuration: 'مدت‌زمان',
  emHitTarget: 'هدف کلیک',
  emHitTargetAuto: 'خودکار (لایه‌های متحرک)',
  emEmptyLayers: 'هنوز لایه‌ای روی این آرتبورد نیست. به Design بروید و شکل بسازید تا اینجا انیمیت کنید.',
  emSwitchDesign: 'رفتن به طراحی',
  emLayersInComp: 'لایه در کامپوزیشن',
  emTimelineHint: 'زمان‌بندی و نوارها در تایم‌لاین مدیریت می‌شوند',
  emTriggerClick: 'کلیک',
  emTriggerHover: 'هاور',
  emTriggerPress: 'فشار',
  emTriggerAuto: 'خودکار',
  emModeToggle: 'تغییر حالت',
  emModeOnce: 'یک‌بار',
  emModeLoop: 'حلقه',
  emModePingPong: 'رفت‌وبرگشت',
  emTplClickToggle: 'کلیک دوحالته',
  emTplPageEntrance: 'ورود صفحه',
  emTplAmbientLoop: 'حلقه‌ی پیوسته',
  emTplHoverState: 'حالت هاور',
  emTplPressState: 'حالت فشار',

  emKeys: 'کی‌فریم‌ها',
  emGraph: 'منحنی',
  emAllClips: 'همه',
  emKeyframe: 'کی‌فریم',
  emKeyPrefix: 'کی‌فریم',
  emAutoKey: 'ثبت خودکار',
  emPlayTitle: 'پخش کلیپ فعال (Space)',
  emPauseTitle: 'توقف (Space)',
  emLoopTitle: 'پخش تکراری',
  emKeyActiveChannels: 'ثبت کی‌فریم کانال‌های فعال',
  emTrimUnused: 'حذف کانال‌های بدون استفاده',

  emLayersSelected: 'لایه',
  emMultiSelect: 'انتخاب چندگانه',
  emNotAnimated: 'بدون انیمیشن',
  emClear: 'پاک کردن',
  emKeyTransform: 'ثبت تبدیل',
  emMotionPresets: 'الگوهای آماده انیمیشن',
  emCurveGraph: 'ویرایشگر منحنی ←',
  emPresetHintLayer: 'برای اعمال کلیک کنید · یا روی تایم‌لاین/لایه بکشید',
  emPresetHintEmpty: 'یک الگو را روی لایه یا نوار تایم‌لاین بکشید',
  emStagger: 'تأخیر پلکانی',
  emTransform: 'تبدیل (Transform)',
  emDragScrub: 'برای تغییر روی برچسب بکشید',
  emMaterial: 'مواد و ظاهر',
  emActiveFx: 'افکت‌های فعال',
  emActiveCount: 'فعال',

  efEmptyTitle: 'بوم تعاملی EcoFlow',
  efEmptyCopy: 'راست‌کلیک کنید یا Shift+A بزنید تا آرتبورد، دارایی‌های EcoMotion، تبدیل، منطق، تایمر و پیش‌نمایش اضافه کنید.',
  efAddPresentOutput: 'افزودن خروجی Present',
  efBrowseNodes: 'مرور نودها…',
  efAddPrefix: 'افزودن',
  efAddNode: 'افزودن نود',
  efAutoLayout: 'چیدمان خودکار',
  efAutoGroup: 'گروه‌بندی خودکار',
  efGroupCount: 'گروه',
  efFitGraph: 'تطبیق گراف با صفحه',
  efSavedMotionAssets: 'دارایی‌های انیمیشن ذخیره‌شده',
  efSavedAssetsEmpty: 'روی هر عنصر یا کلیپ انیمیشن در EcoMotion راست‌کلیک کنید و گزینه‌ی افزودن به دارایی‌های حرکتی را بزنید.',
  efSearchPlaceholder: 'جست‌وجوی آرتبورد، دارایی و نود…',
  efConnectPlaceholder: 'اتصال',
  efCompatibleWith: 'سازگار با',
  efOutput: 'خروجی',
  efInput: 'ورودی',
  efNoMatchingNodes: 'نود مطابقی پیدا نشد.',
  efCatEvents: 'رویدادها',
  efCatAppearance: 'تبدیل و ظاهر',
  efCatLogic: 'منطق، ریاضی و زمان',
  efCatNavigation: 'ناوبری',
  efCatPreview: 'خروجی',
  efPickArtboard: 'انتخاب آرتبورد',
  efPickTarget: 'انتخاب هدف',
  efPickLayer: 'انتخاب لایه',
  efPickText: 'انتخاب متن',
  efSourceMissing: 'منبع پیدا نشد',
  efLoopGuard: 'محافظ حلقه فعال شد',
  efShow: 'نمایش',
  efTest: 'تست',
  efFire: 'اجرا',

  cwSyncToDesign: 'همگام‌سازی با Design',
  cwSyncing: 'در حال همگام‌سازی…',
  cwReset: 'بازنشانی',
  cwOptionsTitle: 'تنظیمات EcoCode',
  cwDesignTokens: 'توکن‌های طراحی CSS',
  cwMotionKeyframes: 'کی‌فریم‌های EcoMotion',
  cwWordWrap: 'شکستن خطوط',
  cwSyncCodeToDesign: 'اعمال کد روی Design',
  cwImportNewArtboard: 'ورود به عنوان آرتبورد جدید',
  cwResetAllEdits: 'بازنشانی همه‌ی ویرایش‌ها',
  cwExport: 'خروجی',
  cwLayersCount: 'لایه',
  cwMotionCount: 'انیمیشن',
  cwLinesCount: 'خط',
  cwEditedSynced: 'ویرایش‌شده · پیش‌نمایش همگام است',
  cwSyncedWithDesign: 'همگام با Design',
  cwAllArtboards: 'همه‌ی آرتبوردها',
  cwFit: 'تطبیق',
  cwEmptyTitle: 'هنوز آرتبوردی وجود ندارد',
  cwEmptyCopy: 'یک آرتبورد در Design بسازید یا مستقیم در EcoCode کد بنویسید تا پیش‌نمایش زنده را ببینید.',
  cwBackToDesign: 'بازگشت به طراحی',
  cwToggleFiles: 'نمایش/مخفی فایل‌های پروژه',
  cwCopyFile: 'کپی فایل فعلی',
  cwCopied: 'کپی شد!',
  cwReloadPreview: 'بارگذاری مجدد پیش‌نمایش',
};

const AR_MODES: ModesCopy = {
  tabLayers: 'الطبقات',
  tabAssets: 'الأصول',
  tabMotion: 'الحركة',
  tabInspector: 'المفتّش',
  collapseSidebar: 'طي اللوحة الجانبية',
  modeDesignTitle: 'لوحة التصميم والتخطيط',
  modeEcoMotionTitle: 'استوديو الحركة والإطارات',
  modeEcoFlowTitle: 'المنطق التفاعلي والتدفقات',
  modeEcoCodeTitle: 'الكود والمعاينة المباشرة',

  emComposition: 'التكوين',
  emNoArtboard: 'لا توجد لوحة رسم',
  emArtboard: 'لوحة رسم',
  emLayer: 'طبقة',
  emClips: 'المقاطع',
  emNewClip: 'مقطع جديد',
  emInitEmpty: 'ابدأ خطاً زمنياً غير إتلافي لهذا التكوين.',
  emInitBtn: 'تشغيل EcoMotion',
  emClipBehavior: 'سلوك المقطع',
  emTrigger: 'المشغّل',
  emPlayback: 'التشغيل',
  emDuration: 'المدة',
  emHitTarget: 'هدف النقر',
  emHitTargetAuto: 'تلقائي (الطبقات المتحركة)',
  emEmptyLayers: 'لا توجد طبقات بعد. انتقل إلى Design لإنشاء أشكال ثم تحريكها هنا.',
  emSwitchDesign: 'الانتقال للتصميم',
  emLayersInComp: 'طبقات في التكوين',
  emTimelineHint: 'أدر التوقيت والأشرطة من الخط الزمني',
  emTriggerClick: 'نقر',
  emTriggerHover: 'تحويم',
  emTriggerPress: 'ضغط',
  emTriggerAuto: 'تلقائي',
  emModeToggle: 'تبديل',
  emModeOnce: 'مرة',
  emModeLoop: 'تكرار',
  emModePingPong: 'ذهاب/إياب',
  emTplClickToggle: 'تبديل بالنقر',
  emTplPageEntrance: 'دخول الصفحة',
  emTplAmbientLoop: 'حلقة مستمرة',
  emTplHoverState: 'حالة التحويم',
  emTplPressState: 'حالة الضغط',

  emKeys: 'المفاتيح',
  emGraph: 'المنحنى',
  emAllClips: 'الكل',
  emKeyframe: 'إطار مفتاحي',
  emKeyPrefix: 'مفتاح',
  emAutoKey: 'تسجيل تلقائي',
  emPlayTitle: 'تشغيل المقطع (Space)',
  emPauseTitle: 'إيقاف مؤقت (Space)',
  emLoopTitle: 'معاينة متكررة',
  emKeyActiveChannels: 'تسجيل القنوات النشطة',
  emTrimUnused: 'إزالة القنوات غير المستخدمة',

  emLayersSelected: 'طبقات',
  emMultiSelect: 'تحديد متعدد',
  emNotAnimated: 'غير متحرك',
  emClear: 'مسح',
  emKeyTransform: 'مفتاح التحويل',
  emMotionPresets: 'قوالب الحركة',
  emCurveGraph: 'محرر المنحنى ←',
  emPresetHintLayer: 'انقر للتطبيق · أو اسحب إلى الخط الزمني',
  emPresetHintEmpty: 'اسحب أي قالب إلى طبقة أو مسار زمني',
  emStagger: 'تتابع',
  emTransform: 'التحويل',
  emDragScrub: 'اسحب التسمية للتعديل',
  emMaterial: 'المادة والمظهر',
  emActiveFx: 'التأثيرات النشطة',
  emActiveCount: 'نشط',

  efEmptyTitle: 'لوحة EcoFlow التفاعلية',
  efEmptyCopy: 'انقر بالزر الأيمن أو اضغط Shift+A لإضافة لوحات رسم وأصول EcoMotion ومنطق ومؤقتات ومخرجات العرض.',
  efAddPresentOutput: 'إضافة مخرج Present',
  efBrowseNodes: 'تصفّح العقد…',
  efAddPrefix: 'إضافة',
  efAddNode: 'إضافة عقدة',
  efAutoLayout: 'ترتيب تلقائي',
  efAutoGroup: 'تجميع تلقائي',
  efGroupCount: 'تجميع',
  efFitGraph: 'ملاءمة المخطط',
  efSavedMotionAssets: 'أصول الحركة المحفوظة',
  efSavedAssetsEmpty: 'انقر بالزر الأيمن على أي حركة في EcoMotion واختر إضافتها إلى أصول الحركة.',
  efSearchPlaceholder: 'ابحث عن اللوحات والأصول والعقد…',
  efConnectPlaceholder: 'ربط',
  efCompatibleWith: 'متوافق مع',
  efOutput: 'مخرج',
  efInput: 'مدخل',
  efNoMatchingNodes: 'لا توجد عقد مطابقة.',
  efCatEvents: 'الأحداث',
  efCatAppearance: 'التحويل والمظهر',
  efCatLogic: 'المنطق والرياضيات والوقت',
  efCatNavigation: 'التنقّل',
  efCatPreview: 'الإخراج',
  efPickArtboard: 'اختر لوحة',
  efPickTarget: 'اختر هدفاً',
  efPickLayer: 'اختر طبقة',
  efPickText: 'اختر نصاً',
  efSourceMissing: 'المصدر مفقود',
  efLoopGuard: 'تم تفعيل حماية الحلقة',
  efShow: 'عرض',
  efTest: 'اختبار',
  efFire: 'تشغيل',

  cwSyncToDesign: 'مزامنة مع Design',
  cwSyncing: 'جارٍ المزامنة…',
  cwReset: 'إعادة ضبط',
  cwOptionsTitle: 'خيارات EcoCode',
  cwDesignTokens: 'متغيرات تصميم CSS',
  cwMotionKeyframes: 'إطارات EcoMotion',
  cwWordWrap: 'التفاف النص',
  cwSyncCodeToDesign: 'تطبيق الكود على Design',
  cwImportNewArtboard: 'استيراد كلوحة جديدة',
  cwResetAllEdits: 'إعادة جميع التعديلات',
  cwExport: 'تصدير',
  cwLayersCount: 'طبقات',
  cwMotionCount: 'حركة',
  cwLinesCount: 'سطر',
  cwEditedSynced: 'معدّل · المعاينة متزامنة',
  cwSyncedWithDesign: 'متزامن مع Design',
  cwAllArtboards: 'كل اللوحات',
  cwFit: 'ملاءمة',
  cwEmptyTitle: 'لا توجد لوحات رسم بعد',
  cwEmptyCopy: 'أنشئ لوحة في Design أو اكتب الكود مباشرة في EcoCode لرؤية المعاينة المباشرة.',
  cwBackToDesign: 'العودة إلى التصميم',
  cwToggleFiles: 'إظهار/إخفاء الملفات',
  cwCopyFile: 'نسخ الملف الحالي',
  cwCopied: 'تم النسخ!',
  cwReloadPreview: 'إعادة تحميل المعاينة',
};

const ZH_MODES: ModesCopy = {
  tabLayers: '图层',
  tabAssets: '资源',
  tabMotion: '动画',
  tabInspector: '属性',
  collapseSidebar: '折叠侧栏',
  modeDesignTitle: '设计画布与布局',
  modeEcoMotionTitle: '关键帧与动效工作室',
  modeEcoFlowTitle: '交互逻辑与流程',
  modeEcoCodeTitle: '代码生成与实时预览',

  emComposition: '合成',
  emNoArtboard: '暂无画板',
  emArtboard: '画板',
  emLayer: '图层',
  emClips: '片段',
  emNewClip: '新建片段',
  emInitEmpty: '为此合成创建无损动效时间轴。',
  emInitBtn: '启用 EcoMotion',
  emClipBehavior: '片段行为',
  emTrigger: '触发方式',
  emPlayback: '播放模式',
  emDuration: '时长',
  emHitTarget: '点击目标',
  emHitTargetAuto: '自动（动画图层）',
  emEmptyLayers: '画板暂无图层，请切换到 Design 绘制图形后再添加动画。',
  emSwitchDesign: '切换到设计',
  emLayersInComp: '个图层在合成中',
  emTimelineHint: '在时间轴中管理时序、色条和开关',
  emTriggerClick: '点击',
  emTriggerHover: '悬停',
  emTriggerPress: '按下',
  emTriggerAuto: '自动',
  emModeToggle: '切换',
  emModeOnce: '单次',
  emModeLoop: '循环',
  emModePingPong: '往返',
  emTplClickToggle: '点击切换',
  emTplPageEntrance: '页面入场',
  emTplAmbientLoop: '循环动效',
  emTplHoverState: '悬停状态',
  emTplPressState: '按压状态',

  emKeys: '关键帧',
  emGraph: '曲线',
  emAllClips: '全部',
  emKeyframe: '关键帧',
  emKeyPrefix: '关键帧',
  emAutoKey: '自动记录',
  emPlayTitle: '播放当前片段 (Space)',
  emPauseTitle: '暂停 (Space)',
  emLoopTitle: '循环预览',
  emKeyActiveChannels: '记录当前激活通道',
  emTrimUnused: '清理未使用通道',

  emLayersSelected: '个图层',
  emMultiSelect: '多选',
  emNotAnimated: '未添加动画',
  emClear: '清空',
  emKeyTransform: '记录变换',
  emMotionPresets: '动效预设',
  emCurveGraph: '曲线编辑器 →',
  emPresetHintLayer: '点击应用 · 或拖到时间轴/图层上',
  emPresetHintEmpty: '将预设拖到图层或时间轴轨道上',
  emStagger: '交错',
  emTransform: '变换',
  emDragScrub: '拖动标签调整数值',
  emMaterial: '材质与外观',
  emActiveFx: '已应用预设',
  emActiveCount: '个激活',

  efEmptyTitle: 'EcoFlow 交互画布',
  efEmptyCopy: '右键点击或按 Shift+A 添加画板、EcoMotion 资源、变换与样式、逻辑、定时器及演示输出。',
  efAddPresentOutput: '添加演示输出',
  efBrowseNodes: '浏览节点…',
  efAddPrefix: '添加',
  efAddNode: '添加节点',
  efAutoLayout: '自动排列',
  efAutoGroup: '自动分组',
  efGroupCount: '分组',
  efFitGraph: '适应视图',
  efSavedMotionAssets: '已保存的动效资源',
  efSavedAssetsEmpty: '在 EcoMotion 中右键点击任意动画并选择添加到动效资源。',
  efSearchPlaceholder: '搜索画板、资源与节点…',
  efConnectPlaceholder: '连接',
  efCompatibleWith: '兼容',
  efOutput: '输出',
  efInput: '输入',
  efNoMatchingNodes: '未找到匹配的节点。',
  efCatEvents: '事件',
  efCatAppearance: '变换与样式',
  efCatLogic: '逻辑、数学与时间',
  efCatNavigation: '导航',
  efCatPreview: '输出',
  efPickArtboard: '选择画板',
  efPickTarget: '选择目标',
  efPickLayer: '选择图层',
  efPickText: '选择文本',
  efSourceMissing: '来源缺失',
  efLoopGuard: '已触发循环保护',
  efShow: '显示',
  efTest: '测试',
  efFire: '触发',

  cwSyncToDesign: '同步到设计',
  cwSyncing: '同步中…',
  cwReset: '重置',
  cwOptionsTitle: 'EcoCode 选项',
  cwDesignTokens: 'CSS 设计变量',
  cwMotionKeyframes: 'EcoMotion 关键帧',
  cwWordWrap: '自动换行',
  cwSyncCodeToDesign: '将代码同步到 Design',
  cwImportNewArtboard: '导入为新画板',
  cwResetAllEdits: '重置所有修改',
  cwExport: '导出',
  cwLayersCount: '图层',
  cwMotionCount: '动效',
  cwLinesCount: '行',
  cwEditedSynced: '已编辑 · 预览已同步',
  cwSyncedWithDesign: '已与 Design 同步',
  cwAllArtboards: '所有画板',
  cwFit: '适应',
  cwEmptyTitle: '暂无画板',
  cwEmptyCopy: '在 Design 中创建画板，或直接在 EcoCode 中编辑代码以查看实时预览。',
  cwBackToDesign: '返回设计',
  cwToggleFiles: '显示/隐藏文件',
  cwCopyFile: '复制当前文件',
  cwCopied: '已复制！',
  cwReloadPreview: '刷新预览',
};

const KO_MODES: ModesCopy = {
  tabLayers: '레이어',
  tabAssets: '에셋',
  tabMotion: '모션',
  tabInspector: '인스펙터',
  collapseSidebar: '사이드바 접기',
  modeDesignTitle: '디자인 캔버스 및 레이아웃',
  modeEcoMotionTitle: '키프레임 및 모션 스튜디오',
  modeEcoFlowTitle: '인터랙티브 로직 및 플로우',
  modeEcoCodeTitle: '코드 생성 및 실시간 미리보기',

  emComposition: '컴포지션',
  emNoArtboard: '아트보드 없음',
  emArtboard: '아트보드',
  emLayer: '레이어',
  emClips: '클립',
  emNewClip: '새 클립',
  emInitEmpty: '이 컴포지션의 모션 타임라인을 시작하세요.',
  emInitBtn: 'EcoMotion 시작',
  emClipBehavior: '클립 동작',
  emTrigger: '트리거',
  emPlayback: '재생 모드',
  emDuration: '길이',
  emHitTarget: '클릭 대상',
  emHitTargetAuto: '자동 (애니메이션 레이어)',
  emEmptyLayers: '레이어가 없습니다. Design으로 이동해 도형을 만든 뒤 애니메이션을 추가하세요.',
  emSwitchDesign: '디자인으로 이동',
  emLayersInComp: '개 레이어',
  emTimelineHint: '타임라인에서 타이밍과 바를 관리하세요',
  emTriggerClick: '클릭',
  emTriggerHover: '호버',
  emTriggerPress: '누름',
  emTriggerAuto: '자동',
  emModeToggle: '토글',
  emModeOnce: '한 번',
  emModeLoop: '반복',
  emModePingPong: '왕복',
  emTplClickToggle: '클릭 토글',
  emTplPageEntrance: '페이지 등장',
  emTplAmbientLoop: '연속 루프',
  emTplHoverState: '호버 상태',
  emTplPressState: '누름 상태',

  emKeys: '키프레임',
  emGraph: '그래프',
  emAllClips: '전체',
  emKeyframe: '키프레임',
  emKeyPrefix: '키',
  emAutoKey: '자동 기록',
  emPlayTitle: '클립 재생 (Space)',
  emPauseTitle: '일시정지 (Space)',
  emLoopTitle: '반복 미리보기',
  emKeyActiveChannels: '활성 채널 키 생성',
  emTrimUnused: '미사용 채널 정리',

  emLayersSelected: '개 레이어',
  emMultiSelect: '다중 선택',
  emNotAnimated: '애니메이션 없음',
  emClear: '지우기',
  emKeyTransform: '변형 키 생성',
  emMotionPresets: '모션 프리셋',
  emCurveGraph: '커브 그래프 →',
  emPresetHintLayer: '클릭하여 적용 · 또는 타임라인으로 드래그',
  emPresetHintEmpty: '프리셋을 레이어나 타임라인에 드래그하세요',
  emStagger: '시차',
  emTransform: '변형',
  emDragScrub: '라벨을 드래그해 조절',
  emMaterial: '재질 및 외관',
  emActiveFx: '활성 프리셋 FX',
  emActiveCount: '활성',

  efEmptyTitle: 'EcoFlow 인터랙티브 캔버스',
  efEmptyCopy: '우클릭하거나 Shift+A를 눌러 아트보드, EcoMotion 에셋, 로직, 타이머 및 출력 노드를 추가하세요.',
  efAddPresentOutput: 'Present 출력 추가',
  efBrowseNodes: '노드 탐색…',
  efAddPrefix: '추가',
  efAddNode: '노드 추가',
  efAutoLayout: '자동 정렬',
  efAutoGroup: '자동 그룹',
  efGroupCount: '그룹',
  efFitGraph: '화면에 맞추기',
  efSavedMotionAssets: '저장된 모션 에셋',
  efSavedAssetsEmpty: 'EcoMotion에서 애니메이션을 우클릭해 모션 에셋에 추가하세요.',
  efSearchPlaceholder: '아트보드, 에셋, 노드 검색…',
  efConnectPlaceholder: '연결',
  efCompatibleWith: '호환:',
  efOutput: '출력',
  efInput: '입력',
  efNoMatchingNodes: '일치하는 노드가 없습니다.',
  efCatEvents: '이벤트',
  efCatAppearance: '변형 및 스타일',
  efCatLogic: '로직, 수학 및 시간',
  efCatNavigation: '내비게이션',
  efCatPreview: '출력',
  efPickArtboard: '아트보드 선택',
  efPickTarget: '대상 선택',
  efPickLayer: '레이어 선택',
  efPickText: '텍스트 선택',
  efSourceMissing: '소스 없음',
  efLoopGuard: '루프 보호 작동됨',
  efShow: '표시',
  efTest: '테스트',
  efFire: '실행',

  cwSyncToDesign: 'Design과 동기화',
  cwSyncing: '동기화 중…',
  cwReset: '초기화',
  cwOptionsTitle: 'EcoCode 옵션',
  cwDesignTokens: 'CSS 디자인 토큰',
  cwMotionKeyframes: 'EcoMotion 키프레임',
  cwWordWrap: '자동 줄바꿈',
  cwSyncCodeToDesign: '코드를 Design에 반영',
  cwImportNewArtboard: '새 아트보드로 가져오기',
  cwResetAllEdits: '모든 편집 초기화',
  cwExport: '내보내기',
  cwLayersCount: '레이어',
  cwMotionCount: '모션',
  cwLinesCount: '줄',
  cwEditedSynced: '편집됨 · 미리보기 동기화됨',
  cwSyncedWithDesign: 'Design과 동기화됨',
  cwAllArtboards: '모든 아트보드',
  cwFit: '맞춤',
  cwEmptyTitle: '아직 아트보드가 없습니다',
  cwEmptyCopy: 'Design에서 아트보드를 만들거나 EcoCode에서 직접 코드를 편집해 보세요.',
  cwBackToDesign: '디자인으로 돌아가기',
  cwToggleFiles: '프로젝트 파일 토글',
  cwCopyFile: '현재 파일 복사',
  cwCopied: '복사됨!',
  cwReloadPreview: '미리보기 새로고침',
};

const RU_MODES: ModesCopy = {
  tabLayers: 'Слои',
  tabAssets: 'Ресурсы',
  tabMotion: 'Движение',
  tabInspector: 'Инспектор',
  collapseSidebar: 'Свернуть панель',
  modeDesignTitle: 'Холст дизайна и макет',
  modeEcoMotionTitle: 'Студия анимации и ключей',
  modeEcoFlowTitle: 'Интерактивная логика и потоки',
  modeEcoCodeTitle: 'Генерация кода и предпросмотр',

  emComposition: 'Композиция',
  emNoArtboard: 'Нет артбордов',
  emArtboard: 'Артборд',
  emLayer: 'Слой',
  emClips: 'Клипы',
  emNewClip: 'Новый клип',
  emInitEmpty: 'Создайте неразрушающий таймлайн анимации для этой композиции.',
  emInitBtn: 'Запустить EcoMotion',
  emClipBehavior: 'Поведение клипа',
  emTrigger: 'Триггер',
  emPlayback: 'Режим',
  emDuration: 'Длительность',
  emHitTarget: 'Область клика',
  emHitTargetAuto: 'Авто (анимированные слои)',
  emEmptyLayers: 'На артборде пока нет слоёв. Перейдите в Design и создайте фигуры.',
  emSwitchDesign: 'Перейти в Design',
  emLayersInComp: 'слоёв в композиции',
  emTimelineHint: 'Управляйте временем и дорожками на таймлайне',
  emTriggerClick: 'Клик',
  emTriggerHover: 'Наведение',
  emTriggerPress: 'Нажатие',
  emTriggerAuto: 'Авто',
  emModeToggle: 'Перекл.',
  emModeOnce: 'Один раз',
  emModeLoop: 'Цикл',
  emModePingPong: 'Туда-обратно',
  emTplClickToggle: 'Переключение кликом',
  emTplPageEntrance: 'Появление экрана',
  emTplAmbientLoop: 'Фоновый цикл',
  emTplHoverState: 'Эффект наведения',
  emTplPressState: 'Эффект нажатия',

  emKeys: 'Ключи',
  emGraph: 'Кривая',
  emAllClips: 'Все',
  emKeyframe: 'Ключ',
  emKeyPrefix: 'Ключ',
  emAutoKey: 'Автоключ',
  emPlayTitle: 'Воспроизвести клип (Space)',
  emPauseTitle: 'Пауза (Space)',
  emLoopTitle: 'Циклический просмотр',
  emKeyActiveChannels: 'Ключ для активных каналов',
  emTrimUnused: 'Удалить пустые каналы',

  emLayersSelected: 'слоёв',
  emMultiSelect: 'Мультивыбор',
  emNotAnimated: 'Без анимации',
  emClear: 'Очистить',
  emKeyTransform: 'Ключ трансформации',
  emMotionPresets: 'Пресеты анимации',
  emCurveGraph: 'График кривой →',
  emPresetHintLayer: 'Клик — применить · Перетащите на таймлайн или слой',
  emPresetHintEmpty: 'Перетащите пресет на слой или дорожку',
  emStagger: 'Сдвиг',
  emTransform: 'Трансформация',
  emDragScrub: 'Тяните подписи для изменения',
  emMaterial: 'Материал и вид',
  emActiveFx: 'Активные пресеты',
  emActiveCount: 'активно',

  efEmptyTitle: 'Интерактивный холст EcoFlow',
  efEmptyCopy: 'Нажмите ПКМ или Shift+A, чтобы добавить артборды, ассеты EcoMotion, логику, таймеры и вывод Present.',
  efAddPresentOutput: 'Добавить вывод Present',
  efBrowseNodes: 'Обзор узлов…',
  efAddPrefix: 'Добавить',
  efAddNode: 'Добавить узел',
  efAutoLayout: 'Авторасстановка',
  efAutoGroup: 'Автогруппа',
  efGroupCount: 'Группа',
  efFitGraph: 'Вписать схему',
  efSavedMotionAssets: 'Сохранённые ассеты',
  efSavedAssetsEmpty: 'Нажмите ПКМ на клипе в EcoMotion и выберите «Добавить в ассеты анимации».',
  efSearchPlaceholder: 'Поиск артбордов, ассетов и узлов…',
  efConnectPlaceholder: 'Соединить',
  efCompatibleWith: 'Совместимо с',
  efOutput: 'выход',
  efInput: 'вход',
  efNoMatchingNodes: 'Подходящие узлы не найдены.',
  efCatEvents: 'События',
  efCatAppearance: 'Трансформация и стиль',
  efCatLogic: 'Логика, математика и время',
  efCatNavigation: 'Навигация',
  efCatPreview: 'Вывод',
  efPickArtboard: 'Выбрать артборд',
  efPickTarget: 'Выбрать цель',
  efPickLayer: 'Выбрать слой',
  efPickText: 'Выбрать текст',
  efSourceMissing: 'Источник не найден',
  efLoopGuard: 'Сработала защита от цикла',
  efShow: 'Показать',
  efTest: 'Тест',
  efFire: 'Запуск',

  cwSyncToDesign: 'Синхронизировать с Design',
  cwSyncing: 'Синхронизация…',
  cwReset: 'Сбросить',
  cwOptionsTitle: 'Параметры EcoCode',
  cwDesignTokens: 'Дизайн-токены CSS',
  cwMotionKeyframes: 'Ключи EcoMotion',
  cwWordWrap: 'Перенос строк',
  cwSyncCodeToDesign: 'Применить код к Design',
  cwImportNewArtboard: 'Импорт как новый артборд',
  cwResetAllEdits: 'Сбросить все правки',
  cwExport: 'Экспорт',
  cwLayersCount: 'слоёв',
  cwMotionCount: 'аним.',
  cwLinesCount: 'строк',
  cwEditedSynced: 'Изменено · превью синхронизировано',
  cwSyncedWithDesign: 'Синхронизировано с Design',
  cwAllArtboards: 'Все артборды',
  cwFit: 'Вписать',
  cwEmptyTitle: 'Пока нет артбордов',
  cwEmptyCopy: 'Создайте артборд в Design или редактируйте код прямо в EcoCode для живого предпросмотра.',
  cwBackToDesign: 'Назад к Design',
  cwToggleFiles: 'Показать/скрыть файлы',
  cwCopyFile: 'Копировать файл',
  cwCopied: 'Скопировано!',
  cwReloadPreview: 'Обновить предпросмотр',
};

export const MODES_COPY: Readonly<Record<AppLanguage, ModesCopy>> = {
  en: EN_MODES,
  fa: FA_MODES,
  ar: AR_MODES,
  zh: ZH_MODES,
  ko: KO_MODES,
  ru: RU_MODES,
};

export function getModesCopy(language: AppLanguage): ModesCopy {
  return MODES_COPY[language] ?? EN_MODES;
}

export function useModesI18n() {
  const [prefs] = useStudioPreferences();
  const language = prefs.language;
  const isRtl = isRtlLanguage(language);
  return {
    language,
    isRtl,
    dir: isRtl ? ('rtl' as const) : ('ltr' as const),
    m: getModesCopy(language),
  };
}
