import {
  isRtlLanguage,
  useStudioPreferences,
  type AppLanguage,
} from './studio-preferences';

/**
 * Localized copy for core Design workspace chrome (ZoomBar, Toolbar,
 * ShortcutOverlay, Inspector) and EcoBot Settings/Chat UI across all 6 languages.
 */
export interface EditorCopy {
  // ZoomBar
  readonly zoomControls: string;
  readonly zoomOut: string;
  readonly zoomIn: string;
  readonly zoomReset: string;
  readonly zoomResetTitle: string;
  readonly fitToScreen: string;

  // Toolbar
  readonly canvasTools: string;
  readonly toolSelectTitle: string;
  readonly toolSelectLabel: string;
  readonly toolScaleTitle: string;
  readonly toolScaleLabel: string;
  readonly toolPanTitle: string;
  readonly toolPanLabel: string;
  readonly toolLineTitle: string;
  readonly toolLineLabel: string;
  readonly toolPenTitle: string;
  readonly toolPenLabel: string;
  readonly toolTextTitle: string;
  readonly toolTextLabel: string;
  readonly toolFrameTitle: string;
  readonly toolFrameLabel: string;
  readonly toolShapesLabel: string;
  readonly toolShapesShort: string;
  readonly toolDragAria: string;
  readonly toolDragTitle: string;

  // ShortcutOverlay
  readonly shortcutsTitle: string;
  readonly shortcutsClose: string;
  readonly shortcutsGroupTools: string;
  readonly shortcutsGroupFile: string;
  readonly shortcutsGroupEdit: string;
  readonly shortcutsGroupObject: string;
  readonly shortcutsGroupView: string;
  readonly shortcutsGroupMotion: string;

  // Inspector
  readonly inspTitle: string;
  readonly inspSections: string;
  readonly inspTabDesign: string;
  readonly inspTabPrototype: string;
  readonly inspProtoActive: string;
  readonly inspCollapse: string;
  readonly inspLayout: string;
  readonly inspAutoLayout: string;
  readonly inspLayoutStatus: string;
  readonly inspConstraints: string;
  readonly inspBoolean: string;
  readonly inspBooleanOps: string;
  readonly inspAppearance: string;
  readonly inspFill: string;
  readonly inspStroke: string;
  readonly inspComponent: string;
  readonly inspShape: string;
  readonly inspVectorPath: string;
  readonly inspImage: string;
  readonly inspTypography: string;
  readonly inspEffects: string;
  readonly inspAddStroke: string;
  readonly inspRemoveFill: string;
  readonly inspNone: string;
  readonly inspMixed: string;
  readonly inspFlipH: string;
  readonly inspFlipV: string;
  readonly inspAlignLeft: string;
  readonly inspAlignHCenter: string;
  readonly inspAlignRight: string;
  readonly inspAlignTop: string;
  readonly inspAlignVCenter: string;
  readonly inspAlignBottom: string;
  readonly inspDistH: string;
  readonly inspDistV: string;
  readonly inspBoolUnion: string;
  readonly inspBoolSubtract: string;
  readonly inspBoolIntersect: string;
  readonly inspBoolExclude: string;
  readonly inspLeft: string;
  readonly inspRight: string;
  readonly inspLeftRight: string;
  readonly inspTop: string;
  readonly inspBottom: string;
  readonly inspTopBottom: string;
  readonly inspCenter: string;
  readonly inspScale: string;
  readonly inspOpacity: string;
  readonly inspCornerRadius: string;
  readonly inspLayerName: string;
  readonly inspToggleVis: string;
  readonly inspToggleLock: string;
  readonly inspDeleteLayer: string;
  readonly inspNoLayer: string;
  readonly inspNoLayerHint: string;
  readonly inspKeySelect: string;
  readonly inspKeyScale: string;
  readonly inspKeyFrame: string;
  readonly inspKeyText: string;

  // Stage Hints
  readonly hintSelect: string;
  readonly hintScale: string;
  readonly hintCreate: string;
  readonly hintShapes: string;
  readonly hintFrame: string;
  readonly hintLine: string;
  readonly hintText: string;
  readonly hintPen: string;
  readonly hintNodeEdit: string;

  // EcoBot Settings
  readonly ebAgentTitle: string;
  readonly ebAgentHint: string;
  readonly ebEnableLabel: string;
  readonly ebEnableDesc: string;
  readonly ebProvidersTitle: string;
  readonly ebProvidersHint: string;
  readonly ebAddProvider: string;
  readonly ebLocalNoKey: string;
  readonly ebActive: string;
  readonly ebPlatform: string;
  readonly ebSafetyTitle: string;
  readonly ebSafetyHint: string;
  readonly ebAutonomyLabel: string;
  readonly ebAutonomyDesc: string;
  readonly ebAutonomyConfirm: string;
  readonly ebAutonomyReadOnly: string;
  readonly ebAutonomyFull: string;
  readonly ebStepLimitLabel: string;
  readonly ebStepLimitDesc: string;
  readonly ebVisualReviewLabel: string;
  readonly ebVisualReviewDesc: string;
  readonly ebResetSettings: string;

  // EcoBot Chat
  readonly ebAskPlaceholder: string;
  readonly ebMessageLabel: string;
  readonly ebOpenChat: string;
  readonly ebCollapseChat: string;
  readonly ebExpandChat: string;
  readonly ebMinimizeChat: string;
  readonly ebNewChat: string;
  readonly ebHistory: string;
  readonly ebSettings: string;
  readonly ebStop: string;
  readonly ebSearchChats: string;
  readonly ebBackToChat: string;
  readonly ebDeleteChat: string;
  readonly ebCopyMessage: string;
  readonly ebCopyReply: string;
  readonly ebEditResend: string;
  readonly ebContinueBuild: string;
  readonly ebSearchModels: string;
  readonly ebRefreshModels: string;
}

const EN: EditorCopy = {
  zoomControls: 'Canvas zoom controls',
  zoomOut: 'Zoom out',
  zoomIn: 'Zoom in',
  zoomReset: 'Reset zoom to 100%',
  zoomResetTitle: 'Reset zoom to 100% (Shift+0)',
  fitToScreen: 'Fit to screen',

  canvasTools: 'Canvas tools',
  toolSelectTitle: 'Select / move (V)',
  toolSelectLabel: 'Select tool',
  toolScaleTitle: 'Scale proportionally (K)',
  toolScaleLabel: 'Scale tool',
  toolPanTitle: 'Pan (H)',
  toolPanLabel: 'Pan tool',
  toolLineTitle: 'Line (L)',
  toolLineLabel: 'Line tool',
  toolPenTitle: 'Pen (P)',
  toolPenLabel: 'Pen tool',
  toolTextTitle: 'Text (T)',
  toolTextLabel: 'Text tool',
  toolFrameTitle: 'Frame (F)',
  toolFrameLabel: 'Frame tool',
  toolShapesLabel: 'Shapes tool',
  toolShapesShort: 'Shapes',
  toolDragAria: 'Move toolbar to top, bottom, left, or right edge',
  toolDragTitle: 'Drag to dock toolbar (Top, Bottom, Left, Right)',

  shortcutsTitle: 'Keyboard shortcuts',
  shortcutsClose: 'Close shortcuts',
  shortcutsGroupTools: 'Tools',
  shortcutsGroupFile: 'File',
  shortcutsGroupEdit: 'Edit',
  shortcutsGroupObject: 'Object',
  shortcutsGroupView: 'View',
  shortcutsGroupMotion: 'EcoMotion Timeline',

  inspTitle: 'Inspector',
  inspSections: 'Inspector sections',
  inspTabDesign: 'Design',
  inspTabPrototype: 'Prototype',
  inspProtoActive: 'Prototype interactions active',
  inspCollapse: 'Collapse Inspector',
  inspLayout: 'Layout',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: 'Layout status',
  inspConstraints: 'Constraints',
  inspBoolean: 'Boolean',
  inspBooleanOps: 'Boolean operations',
  inspAppearance: 'Appearance',
  inspFill: 'Fill',
  inspStroke: 'Stroke',
  inspComponent: 'Component',
  inspShape: 'Shape',
  inspVectorPath: 'Vector path',
  inspImage: 'Image',
  inspTypography: 'Typography',
  inspEffects: 'Effects',
  inspAddStroke: 'Add stroke',
  inspRemoveFill: 'Remove fill',
  inspNone: 'None',
  inspMixed: 'Mixed',
  inspFlipH: 'Flip horizontal',
  inspFlipV: 'Flip vertical',
  inspAlignLeft: 'Align left',
  inspAlignHCenter: 'Align horizontal center',
  inspAlignRight: 'Align right',
  inspAlignTop: 'Align top',
  inspAlignVCenter: 'Align vertical center',
  inspAlignBottom: 'Align bottom',
  inspDistH: 'Distribute horizontal spacing',
  inspDistV: 'Distribute vertical spacing',
  inspBoolUnion: 'Union',
  inspBoolSubtract: 'Subtract',
  inspBoolIntersect: 'Intersect',
  inspBoolExclude: 'Exclude',
  inspLeft: 'Left',
  inspRight: 'Right',
  inspLeftRight: 'Left and right',
  inspTop: 'Top',
  inspBottom: 'Bottom',
  inspTopBottom: 'Top and bottom',
  inspCenter: 'Center',
  inspScale: 'Scale',
  inspOpacity: 'Opacity',
  inspCornerRadius: 'Corner radius',
  inspLayerName: 'Layer name',
  inspToggleVis: 'Toggle visibility',
  inspToggleLock: 'Toggle lock',
  inspDeleteLayer: 'Delete layer',
  inspNoLayer: 'No layer selected',
  inspNoLayerHint: 'Click any object on the canvas, or Shift-click to select multiple layers.',
  inspKeySelect: 'Select',
  inspKeyScale: 'Scale',
  inspKeyFrame: 'Frame',
  inspKeyText: 'Text',

  hintSelect: 'Click to select · Drag marquee · 2×click drills in · Enter edits path',
  hintScale: 'Scale tool (K) · Drag any handle to scale proportionally (fonts, strokes & radii) · V returns to Select',
  hintCreate: 'Drag to draw · Click deselects · Shift squares · Alt draws from centre',
  hintShapes: 'Drag to draw the selected shape · Hover the Shapes slot for more · Shift squares · Alt from centre',
  hintFrame: 'Drag to draw or wrap layers · Click stamps 100×100 · Hover Frame for device presets',
  hintLine: 'Drag to draw a line · Shift locks 45° · Alt draws from centre · Endpoint dots set length and angle',
  hintText: 'Click to type · Drag for a text box',
  hintPen: 'Click for corner · Drag for curve · Click first point to close · Enter finishes · Escape cancels',
  hintNodeEdit: 'Node edit · Click an edge to add a point · Drag points or handles · Alt-drag an anchor to curve · Escape exits',

  ebAgentTitle: 'EcoBot Agent',
  ebAgentHint: 'Connect one or more AI providers to drive Design, EcoMotion, EcoFlow, and Present. Off by default.',
  ebEnableLabel: 'Enable Agent Mode',
  ebEnableDesc: 'Shows the docked EcoBot panel and enables autonomous workspace tools.',
  ebProvidersTitle: 'Providers & API Keys',
  ebProvidersHint: 'Add multiple platforms and switch models freely inside the chat panel. Keys stay saved locally in this browser across reloads.',
  ebAddProvider: '+ Add provider',
  ebLocalNoKey: 'Local · No key needed',
  ebActive: 'Active',
  ebPlatform: 'Platform',
  ebSafetyTitle: 'Safety & Limits',
  ebSafetyHint: 'Control destructive action confirmations, step limits, and visual self-review.',
  ebAutonomyLabel: 'Safety & Autonomy',
  ebAutonomyDesc: 'Ask before large deletions, keep strictly read-only, or allow full edits.',
  ebAutonomyConfirm: 'Confirm',
  ebAutonomyReadOnly: 'Read-only',
  ebAutonomyFull: 'Full',
  ebStepLimitLabel: 'Step Limit per Turn',
  ebStepLimitDesc: 'Maximum consecutive tool steps EcoBot can run before pausing.',
  ebVisualReviewLabel: 'Auto Visual Review',
  ebVisualReviewDesc: 'Allow EcoBot to capture artboard snapshots to verify layout spacing and contrast.',
  ebResetSettings: 'Reset EcoBot settings',

  ebAskPlaceholder: 'Ask EcoBot…',
  ebMessageLabel: 'Message EcoBot',
  ebOpenChat: 'Open EcoBot chat',
  ebCollapseChat: 'Collapse EcoBot',
  ebExpandChat: 'Expand EcoBot chat',
  ebMinimizeChat: 'Minimize EcoBot',
  ebNewChat: 'New chat',
  ebHistory: 'Conversation history',
  ebSettings: 'EcoBot Settings',
  ebStop: 'Stop EcoBot',
  ebSearchChats: 'Search conversations…',
  ebBackToChat: 'Back to chat',
  ebDeleteChat: 'Delete conversation',
  ebCopyMessage: 'Copy message',
  ebCopyReply: 'Copy reply',
  ebEditResend: 'Edit and resend',
  ebContinueBuild: 'Continue building',
  ebSearchModels: 'Search models or paste ID…',
  ebRefreshModels: 'Refresh available models',
};

const FA: EditorCopy = {
  zoomControls: 'کنترل بزرگ‌نمایی بوم',
  zoomOut: 'کوچک‌نمایی',
  zoomIn: 'بزرگ‌نمایی',
  zoomReset: 'بازنشانی زوم به ۱۰۰٪',
  zoomResetTitle: 'بازنشانی زوم به ۱۰۰٪ (Shift+0)',
  fitToScreen: 'اندازه صفحه',

  canvasTools: 'ابزارهای بوم',
  toolSelectTitle: 'انتخاب / جابه‌جایی (V)',
  toolSelectLabel: 'ابزار انتخاب',
  toolScaleTitle: 'تغییر اندازه متناسب (K)',
  toolScaleLabel: 'ابزار مقیاس',
  toolPanTitle: 'جابه‌جایی بوم (H)',
  toolPanLabel: 'ابزار دست',
  toolLineTitle: 'خط (L)',
  toolLineLabel: 'ابزار خط',
  toolPenTitle: 'قلم (P)',
  toolPenLabel: 'ابزار قلم',
  toolTextTitle: 'متن (T)',
  toolTextLabel: 'ابزار متن',
  toolFrameTitle: 'فریم (F)',
  toolFrameLabel: 'ابزار فریم',
  toolShapesLabel: 'ابزار شکل‌ها',
  toolShapesShort: 'شکل‌ها',
  toolDragAria: 'جابه‌جایی نوار ابزار به بالا، پایین، چپ یا راست',
  toolDragTitle: 'برای چسباندن نوار ابزار بکشید (بالا، پایین، چپ، راست)',

  shortcutsTitle: 'میانبرهای صفحه‌کلید',
  shortcutsClose: 'بستن میانبرها',
  shortcutsGroupTools: 'ابزارها',
  shortcutsGroupFile: 'فایل',
  shortcutsGroupEdit: 'ویرایش',
  shortcutsGroupObject: 'آبجکت',
  shortcutsGroupView: 'نمایش',
  shortcutsGroupMotion: 'تایم‌لاین EcoMotion',

  inspTitle: 'بازرس ویژگی‌ها',
  inspSections: 'بخش‌های بازرس',
  inspTabDesign: 'طراحی',
  inspTabPrototype: 'پروتوتایپ',
  inspProtoActive: 'تعامل‌های پروتوتایپ فعال است',
  inspCollapse: 'بستن پنل ویژگی‌ها',
  inspLayout: 'چیدمان',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: 'وضعیت چیدمان',
  inspConstraints: 'قیود',
  inspBoolean: 'عملیات بولی',
  inspBooleanOps: 'عملیات بولی',
  inspAppearance: 'ظاهر',
  inspFill: 'رنگ پرکننده',
  inspStroke: 'حاشیه',
  inspComponent: 'کامپوننت',
  inspShape: 'شکل',
  inspVectorPath: 'مسیر برداری',
  inspImage: 'تصویر',
  inspTypography: 'تایپوگرافی',
  inspEffects: 'افکت‌ها',
  inspAddStroke: 'افزودن حاشیه',
  inspRemoveFill: 'حذف رنگ',
  inspNone: 'هیچ‌کدام',
  inspMixed: 'مختلط',
  inspFlipH: 'قرینه افقی',
  inspFlipV: 'قرینه عمودی',
  inspAlignLeft: 'تراز به چپ',
  inspAlignHCenter: 'تراز افقی در مرکز',
  inspAlignRight: 'تراز به راست',
  inspAlignTop: 'تراز به بالا',
  inspAlignVCenter: 'تراز عمودی در مرکز',
  inspAlignBottom: 'تراز به پایین',
  inspDistH: 'توزیع فاصله افقی',
  inspDistV: 'توزیع فاصله عمودی',
  inspBoolUnion: 'اتحاد',
  inspBoolSubtract: 'تفریق',
  inspBoolIntersect: 'اشتراک',
  inspBoolExclude: 'استثنا',
  inspLeft: 'چپ',
  inspRight: 'راست',
  inspLeftRight: 'چپ و راست',
  inspTop: 'بالا',
  inspBottom: 'پایین',
  inspTopBottom: 'بالا و پایین',
  inspCenter: 'مرکز',
  inspScale: 'مقیاس',
  inspOpacity: 'شفافیت',
  inspCornerRadius: 'شعاع گوشه',
  inspLayerName: 'نام لایه',
  inspToggleVis: 'نمایش یا پنهان‌کردن',
  inspToggleLock: 'قفل یا باز کردن',
  inspDeleteLayer: 'حذف لایه',
  inspNoLayer: 'هیچ لایه‌ای انتخاب نشده است',
  inspNoLayerHint: 'روی یکی از آبجکت‌های بوم کلیک کنید یا برای انتخاب چند لایه Shift را نگه دارید.',
  inspKeySelect: 'انتخاب',
  inspKeyScale: 'مقیاس',
  inspKeyFrame: 'فریم',
  inspKeyText: 'متن',

  hintSelect: 'کلیک برای انتخاب · کشیدن برای کادر انتخاب · دوبارکلیک برای ورود به گروه · Enter ویرایش مسیر',
  hintScale: 'ابزار مقیاس (K) · دستگیره را بکشید تا متناسب مقیاس شود · V بازگشت به انتخاب',
  hintCreate: 'برای رسم بکشید · Shift مربع می‌سازد · Alt از مرکز رسم می‌کند',
  hintShapes: 'برای رسم شکل بکشید · روی شکل‌ها بمانید تا شکل‌های دیگر باز شود · Shift مربع · Alt از مرکز',
  hintFrame: 'برای رسم یا دربرگرفتن لایه‌ها بکشید · کلیک فریم ۱۰۰×۱۰۰ می‌سازد',
  hintLine: 'برای رسم خط بکشید · Shift زاویه ۴۵° قفل می‌کند · Alt از مرکز رسم می‌کند',
  hintText: 'برای تایپ کلیک کنید · برای کادر متن بکشید',
  hintPen: 'کلیک برای زاویه · کشیدن برای منحنی · Enter پایان · Escape لغو',
  hintNodeEdit: 'ویرایش گره · کلیک روی لبه برای افزودن نقطه · کشیدن گره یا دسته · Escape خروج',

  ebAgentTitle: 'دستیار EcoBot',
  ebAgentHint: 'یک یا چند سرویس هوش مصنوعی متصل کنید تا Design، EcoMotion، EcoFlow و Present را هدایت کند. به‌صورت پیش‌فرض خاموش است.',
  ebEnableLabel: 'فعال‌سازی حالت دستیار',
  ebEnableDesc: 'پنل EcoBot را نمایش می‌دهد و ابزارهای خودکار محیط کار را فعال می‌کند.',
  ebProvidersTitle: 'سرویس‌دهنده‌ها و کلیدهای API',
  ebProvidersHint: 'چند پلتفرم اضافه کنید و آزادانه داخل پنل گفتگو مدل‌ها را عوض کنید. کلیدها به‌صورت محلی ذخیره می‌شوند.',
  ebAddProvider: '+ افزودن سرویس',
  ebLocalNoKey: 'محلی · بدون نیاز به کلید',
  ebActive: 'فعال',
  ebPlatform: 'پلتفرم',
  ebSafetyTitle: 'ایمنی و محدودیت‌ها',
  ebSafetyHint: 'تأیید عملیات حساس، سقف گام‌ها و بازبینی تصویری خودکار را تنظیم کنید.',
  ebAutonomyLabel: 'ایمنی و استقلال',
  ebAutonomyDesc: 'قبل از حذف‌های بزرگ بپرسد، فقط خواندنی باشد، یا اجازه ویرایش کامل داشته باشد.',
  ebAutonomyConfirm: 'با تأیید',
  ebAutonomyReadOnly: 'فقط خواندنی',
  ebAutonomyFull: 'کامل',
  ebStepLimitLabel: 'حداکثر گام در هر پاسخ',
  ebStepLimitDesc: 'بیشترین تعداد گام متوالی که EcoBot پیش از توقف اجرا می‌کند.',
  ebVisualReviewLabel: 'بازبینی تصویری خودکار',
  ebVisualReviewDesc: 'اجازه می‌دهد EcoBot از آرتبورد اسنپ‌شات بگیرد و فاصله‌ها و کنتراست را بررسی کند.',
  ebResetSettings: 'بازنشانی تنظیمات EcoBot',

  ebAskPlaceholder: 'از EcoBot بپرسید…',
  ebMessageLabel: 'پیام به EcoBot',
  ebOpenChat: 'باز کردن گفتگوی EcoBot',
  ebCollapseChat: 'جمع کردن EcoBot',
  ebExpandChat: 'گسترش گفتگوی EcoBot',
  ebMinimizeChat: 'کوچک کردن EcoBot',
  ebNewChat: 'گفتگوی جدید',
  ebHistory: 'تاریخچه گفتگوها',
  ebSettings: 'تنظیمات EcoBot',
  ebStop: 'توقف EcoBot',
  ebSearchChats: 'جستجو در گفتگوها…',
  ebBackToChat: 'بازگشت به گفتگو',
  ebDeleteChat: 'حذف گفتگو',
  ebCopyMessage: 'کپی پیام',
  ebCopyReply: 'کپی پاسخ',
  ebEditResend: 'ویرایش و ارسال مجدد',
  ebContinueBuild: 'ادامه ساخت',
  ebSearchModels: 'جستجوی مدل یا چسباندن شناسه…',
  ebRefreshModels: 'به‌روزرسانی مدل‌های در دسترس',
};

const AR: EditorCopy = {
  zoomControls: 'عناصر تكبير اللوحة',
  zoomOut: 'تصغير',
  zoomIn: 'تكبير',
  zoomReset: 'إعادة التكبير إلى ١٠٠٪',
  zoomResetTitle: 'إعادة التكبير إلى ١٠٠٪ (Shift+0)',
  fitToScreen: 'ملاءمة الشاشة',

  canvasTools: 'أدوات اللوحة',
  toolSelectTitle: 'تحديد / نقل (V)',
  toolSelectLabel: 'أداة التحديد',
  toolScaleTitle: 'تغيير الحجم النسبي (K)',
  toolScaleLabel: 'أداة المقياس',
  toolPanTitle: 'تحريك اللوحة (H)',
  toolPanLabel: 'أداة اليد',
  toolLineTitle: 'خط (L)',
  toolLineLabel: 'أداة الخط',
  toolPenTitle: 'قلم (P)',
  toolPenLabel: 'أداة القلم',
  toolTextTitle: 'نص (T)',
  toolTextLabel: 'أداة النص',
  toolFrameTitle: 'إطار (F)',
  toolFrameLabel: 'أداة الإطار',
  toolShapesLabel: 'أداة الأشكال',
  toolShapesShort: 'الأشكال',
  toolDragAria: 'نقل شريط الأدوات للأعلى أو الأسفل أو اليسار أو اليمين',
  toolDragTitle: 'اسحب لتثبيت شريط الأدوات (أعلى، أسفل، يسار، يمين)',

  shortcutsTitle: 'اختصارات لوحة المفاتيح',
  shortcutsClose: 'إغلاق الاختصارات',
  shortcutsGroupTools: 'الأدوات',
  shortcutsGroupFile: 'ملف',
  shortcutsGroupEdit: 'تحرير',
  shortcutsGroupObject: 'عنصر',
  shortcutsGroupView: 'عرض',
  shortcutsGroupMotion: 'خط EcoMotion الزمني',

  inspTitle: 'مفتش الخصائص',
  inspSections: 'أقسام المفتش',
  inspTabDesign: 'تصميم',
  inspTabPrototype: 'نموذج أولي',
  inspProtoActive: 'تفاعلات النموذج الأولي نشطة',
  inspCollapse: 'طي المفتش',
  inspLayout: 'التخطيط',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: 'حالة التخطيط',
  inspConstraints: 'القيود',
  inspBoolean: 'منطقية',
  inspBooleanOps: 'عمليات منطقية',
  inspAppearance: 'المظهر',
  inspFill: 'التعبئة',
  inspStroke: 'الحد',
  inspComponent: 'مكوّن',
  inspShape: 'شكل',
  inspVectorPath: 'مسار متجهي',
  inspImage: 'صورة',
  inspTypography: 'الخطوط',
  inspEffects: 'التأثيرات',
  inspAddStroke: 'إضافة حد',
  inspRemoveFill: 'إزالة التعبئة',
  inspNone: 'بلا',
  inspMixed: 'مختلط',
  inspFlipH: 'قلب أفقي',
  inspFlipV: 'قلب عمودي',
  inspAlignLeft: 'محاذاة لليسار',
  inspAlignHCenter: 'توسيط أفقي',
  inspAlignRight: 'محاذاة لليمين',
  inspAlignTop: 'محاذاة للأعلى',
  inspAlignVCenter: 'توسيط عمودي',
  inspAlignBottom: 'محاذاة للأسفل',
  inspDistH: 'توزيع أفقي متساوٍ',
  inspDistV: 'توزيع عمودي متساوٍ',
  inspBoolUnion: 'دمج',
  inspBoolSubtract: 'طرح',
  inspBoolIntersect: 'تقاطع',
  inspBoolExclude: 'استبعاد',
  inspLeft: 'يسار',
  inspRight: 'يمين',
  inspLeftRight: 'يسار ويمين',
  inspTop: 'أعلى',
  inspBottom: 'أسفل',
  inspTopBottom: 'أعلى وأسفل',
  inspCenter: 'الوسط',
  inspScale: 'مقياس',
  inspOpacity: 'الشفافية',
  inspCornerRadius: 'استدارة الزوايا',
  inspLayerName: 'اسم الطبقة',
  inspToggleVis: 'إظهار أو إخفاء',
  inspToggleLock: 'قفل أو فتح',
  inspDeleteLayer: 'حذف الطبقة',
  inspNoLayer: 'لا توجد طبقة محددة',
  inspNoLayerHint: 'انقر على أي عنصر في اللوحة، أو اضغط Shift لتحديد عدة طبقات.',
  inspKeySelect: 'تحديد',
  inspKeyScale: 'مقياس',
  inspKeyFrame: 'إطار',
  inspKeyText: 'نص',

  hintSelect: 'انقر للتحديد · اسحب للتحديد المربع · نقرتان للدخول · Enter لتعديل المسار',
  hintScale: 'أداة المقياس (K) · اسحب أي مقبض للتكبير المتناسب · V للعودة للتحديد',
  hintCreate: 'اسحب للرسم · Shift يرسم مربعًا · Alt من المركز',
  hintShapes: 'اسحب لرسم الشكل المحدد · مرّر المؤشر على الأشكال للمزيد',
  hintFrame: 'اسحب للرسم أو احتواء الطبقات · نقرة واحدة تنشئ 100×100',
  hintLine: 'اسحب لرسم خط · Shift يثبت زاوية 45° · Alt من المركز',
  hintText: 'انقر للكتابة · اسحب لمربع نص',
  hintPen: 'انقر للزاوية · اسحب للمنحنى · Enter للإنهاء · Escape للإلغاء',
  hintNodeEdit: 'تعديل العقد · انقر على الحافة لإضافة نقطة · اسحب النقاط أو المقابض · Escape للخروج',

  ebAgentTitle: 'مساعد EcoBot',
  ebAgentHint: 'وصّل مزوّد ذكاء اصطناعي واحدًا أو أكثر لتشغيل Design وEcoMotion وEcoFlow وPresent. مغلق افتراضيًا.',
  ebEnableLabel: 'تفعيل وضع المساعد',
  ebEnableDesc: 'يُظهر لوحة EcoBot ويفعّل أدوات مساحة العمل التلقائية.',
  ebProvidersTitle: 'المزوّدون ومفاتيح API',
  ebProvidersHint: 'أضف عدة منصات وبدّل النماذج بحرية داخل لوحة المحادثة. تُحفظ المفاتيح محليًا.',
  ebAddProvider: '+ إضافة مزوّد',
  ebLocalNoKey: 'محلي · لا يحتاج مفتاحًا',
  ebActive: 'نشط',
  ebPlatform: 'المنصة',
  ebSafetyTitle: 'الأمان والحدود',
  ebSafetyHint: 'تحكّم في تأكيد الإجراءات الحساسة وحد الخطوات والمراجعة البصرية.',
  ebAutonomyLabel: 'الأمان والاستقلالية',
  ebAutonomyDesc: 'السؤال قبل الحذف الكبير، قراءة فقط، أو السماح بالتعديل الكامل.',
  ebAutonomyConfirm: 'تأكيد',
  ebAutonomyReadOnly: 'قراءة فقط',
  ebAutonomyFull: 'كامل',
  ebStepLimitLabel: 'حد الخطوات لكل رد',
  ebStepLimitDesc: 'الحد الأقصى للخطوات المتتالية قبل توقف EcoBot مؤقتًا.',
  ebVisualReviewLabel: 'المراجعة البصرية التلقائية',
  ebVisualReviewDesc: 'السماح لـ EcoBot بالتقاط صور للوحات للتحقق من التباعد والتباين.',
  ebResetSettings: 'إعادة ضبط إعدادات EcoBot',

  ebAskPlaceholder: 'اسأل EcoBot…',
  ebMessageLabel: 'مراسلة EcoBot',
  ebOpenChat: 'فتح محادثة EcoBot',
  ebCollapseChat: 'طي EcoBot',
  ebExpandChat: 'توسيع محادثة EcoBot',
  ebMinimizeChat: 'تصغير EcoBot',
  ebNewChat: 'محادثة جديدة',
  ebHistory: 'سجل المحادثات',
  ebSettings: 'إعدادات EcoBot',
  ebStop: 'إيقاف EcoBot',
  ebSearchChats: 'ابحث في المحادثات…',
  ebBackToChat: 'العودة إلى المحادثة',
  ebDeleteChat: 'حذف المحادثة',
  ebCopyMessage: 'نسخ الرسالة',
  ebCopyReply: 'نسخ الرد',
  ebEditResend: 'تعديل وإعادة الإرسال',
  ebContinueBuild: 'متابعة البناء',
  ebSearchModels: 'ابحث عن نموذج أو الصق المعرّف…',
  ebRefreshModels: 'تحديث النماذج المتاحة',
};

const ZH: EditorCopy = {
  zoomControls: '画布缩放控制',
  zoomOut: '缩小',
  zoomIn: '放大',
  zoomReset: '重置缩放为 100%',
  zoomResetTitle: '重置缩放为 100% (Shift+0)',
  fitToScreen: '适应屏幕',

  canvasTools: '画布工具',
  toolSelectTitle: '选择 / 移动 (V)',
  toolSelectLabel: '选择工具',
  toolScaleTitle: '等比缩放 (K)',
  toolScaleLabel: '缩放工具',
  toolPanTitle: '平移 (H)',
  toolPanLabel: '平移工具',
  toolLineTitle: '线条 (L)',
  toolLineLabel: '线条工具',
  toolPenTitle: '钢笔 (P)',
  toolPenLabel: '钢笔工具',
  toolTextTitle: '文本 (T)',
  toolTextLabel: '文本工具',
  toolFrameTitle: '画框 (F)',
  toolFrameLabel: '画框工具',
  toolShapesLabel: '形状工具',
  toolShapesShort: '形状',
  toolDragAria: '将工具栏停靠至上、下、左或右边缘',
  toolDragTitle: '拖动以停靠工具栏（上、下、左、右）',

  shortcutsTitle: '键盘快捷键',
  shortcutsClose: '关闭快捷键',
  shortcutsGroupTools: '工具',
  shortcutsGroupFile: '文件',
  shortcutsGroupEdit: '编辑',
  shortcutsGroupObject: '对象',
  shortcutsGroupView: '视图',
  shortcutsGroupMotion: 'EcoMotion 时间轴',

  inspTitle: '属性检查器',
  inspSections: '检查器分区',
  inspTabDesign: '设计',
  inspTabPrototype: '原型',
  inspProtoActive: '原型交互已启用',
  inspCollapse: '折叠检查器',
  inspLayout: '布局',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: '布局状态',
  inspConstraints: '约束',
  inspBoolean: '布尔运算',
  inspBooleanOps: '布尔运算',
  inspAppearance: '外观',
  inspFill: '填充',
  inspStroke: '描边',
  inspComponent: '组件',
  inspShape: '形状',
  inspVectorPath: '矢量路径',
  inspImage: '图片',
  inspTypography: '排版',
  inspEffects: '效果',
  inspAddStroke: '添加描边',
  inspRemoveFill: '移除填充',
  inspNone: '无',
  inspMixed: '混合',
  inspFlipH: '水平翻转',
  inspFlipV: '垂直翻转',
  inspAlignLeft: '左对齐',
  inspAlignHCenter: '水平居中',
  inspAlignRight: '右对齐',
  inspAlignTop: '顶对齐',
  inspAlignVCenter: '垂直居中',
  inspAlignBottom: '底对齐',
  inspDistH: '水平均分间距',
  inspDistV: '垂直均分间距',
  inspBoolUnion: '并集',
  inspBoolSubtract: '减去',
  inspBoolIntersect: '交集',
  inspBoolExclude: '差集',
  inspLeft: '左',
  inspRight: '右',
  inspLeftRight: '左右',
  inspTop: '上',
  inspBottom: '下',
  inspTopBottom: '上下',
  inspCenter: '居中',
  inspScale: '缩放',
  inspOpacity: '不透明度',
  inspCornerRadius: '圆角半径',
  inspLayerName: '图层名称',
  inspToggleVis: '切换可见性',
  inspToggleLock: '切换锁定',
  inspDeleteLayer: '删除图层',
  inspNoLayer: '未选择图层',
  inspNoLayerHint: '点击画布上的任意对象，或按住 Shift 点击以选择多个图层。',
  inspKeySelect: '选择',
  inspKeyScale: '缩放',
  inspKeyFrame: '画框',
  inspKeyText: '文本',

  hintSelect: '点击选择 · 拖拽框选 · 双击进入 · Enter 编辑路径',
  hintScale: '缩放工具 (K) · 拖动控制点等比缩放 · V 返回选择',
  hintCreate: '拖拽绘制 · Shift 正形 · Alt 从中心绘制',
  hintShapes: '拖拽绘制所选形状 · 悬停形状按钮查看更多',
  hintFrame: '拖拽绘制或包裹图层 · 单击生成 100×100',
  hintLine: '拖拽画线 · Shift 锁定 45° · Alt 从中心绘制',
  hintText: '点击输入 · 拖拽创建文本框',
  hintPen: '点击拐角 · 拖拽曲线 · Enter 完成 · Escape 取消',
  hintNodeEdit: '节点编辑 · 点击边缘添加点 · 拖动节点或手柄 · Escape 退出',

  ebAgentTitle: 'EcoBot 智能体',
  ebAgentHint: '连接一个或多个 AI 提供商以驱动 Design、EcoMotion、EcoFlow 与预览。默认关闭。',
  ebEnableLabel: '启用智能体模式',
  ebEnableDesc: '显示 EcoBot 面板并启用工作区自动工具。',
  ebProvidersTitle: '提供商与 API 密钥',
  ebProvidersHint: '可添加多个平台并在聊天面板中自由切换模型。密钥仅保存在本地浏览器中。',
  ebAddProvider: '+ 添加提供商',
  ebLocalNoKey: '本地 · 无需密钥',
  ebActive: '当前使用',
  ebPlatform: '平台',
  ebSafetyTitle: '安全与限制',
  ebSafetyHint: '控制危险操作确认、步数上限与自动视觉审查。',
  ebAutonomyLabel: '安全与自主权',
  ebAutonomyDesc: '在大量删除前询问、仅限只读，或允许完整编辑。',
  ebAutonomyConfirm: '确认',
  ebAutonomyReadOnly: '只读',
  ebAutonomyFull: '完全',
  ebStepLimitLabel: '每轮步数上限',
  ebStepLimitDesc: 'EcoBot 在暂停前可连续执行的最大工具步数。',
  ebVisualReviewLabel: '自动视觉审查',
  ebVisualReviewDesc: '允许 EcoBot 截取画板快照以检查间距与对比度。',
  ebResetSettings: '重置 EcoBot 设置',

  ebAskPlaceholder: '向 EcoBot 提问…',
  ebMessageLabel: '发送消息给 EcoBot',
  ebOpenChat: '打开 EcoBot 对话',
  ebCollapseChat: '折叠 EcoBot',
  ebExpandChat: '展开 EcoBot 对话',
  ebMinimizeChat: '最小化 EcoBot',
  ebNewChat: '新对话',
  ebHistory: '对话历史',
  ebSettings: 'EcoBot 设置',
  ebStop: '停止 EcoBot',
  ebSearchChats: '搜索对话…',
  ebBackToChat: '返回对话',
  ebDeleteChat: '删除对话',
  ebCopyMessage: '复制消息',
  ebCopyReply: '复制回复',
  ebEditResend: '编辑并重发',
  ebContinueBuild: '继续构建',
  ebSearchModels: '搜索模型或粘贴 ID…',
  ebRefreshModels: '刷新可用模型',
};

const KO: EditorCopy = {
  zoomControls: '캔버스 확대/축소 컨트롤',
  zoomOut: '축소',
  zoomIn: '확대',
  zoomReset: '100%로 초기화',
  zoomResetTitle: '100%로 초기화 (Shift+0)',
  fitToScreen: '화면에 맞추기',

  canvasTools: '캔버스 도구',
  toolSelectTitle: '선택 / 이동 (V)',
  toolSelectLabel: '선택 도구',
  toolScaleTitle: '비율 크기 조절 (K)',
  toolScaleLabel: '크기 조절 도구',
  toolPanTitle: '이동 (H)',
  toolPanLabel: '손 도구',
  toolLineTitle: '선 (L)',
  toolLineLabel: '선 도구',
  toolPenTitle: '펜 (P)',
  toolPenLabel: '펜 도구',
  toolTextTitle: '텍스트 (T)',
  toolTextLabel: '텍스트 도구',
  toolFrameTitle: '프레임 (F)',
  toolFrameLabel: '프레임 도구',
  toolShapesLabel: '도형 도구',
  toolShapesShort: '도형',
  toolDragAria: '도구 모음을 상단, 하단, 왼쪽, 오른쪽 가장자리로 이동',
  toolDragTitle: '드래그하여 도구 모음 고정 (상/하/좌/우)',

  shortcutsTitle: '키보드 단축키',
  shortcutsClose: '단축키 닫기',
  shortcutsGroupTools: '도구',
  shortcutsGroupFile: '파일',
  shortcutsGroupEdit: '편집',
  shortcutsGroupObject: '개체',
  shortcutsGroupView: '보기',
  shortcutsGroupMotion: 'EcoMotion 타임라인',

  inspTitle: '속성 검사기',
  inspSections: '검사기 섹션',
  inspTabDesign: '디자인',
  inspTabPrototype: '프로토타입',
  inspProtoActive: '프로토타입 인터랙션 활성',
  inspCollapse: '검사기 접기',
  inspLayout: '레이아웃',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: '레이아웃 상태',
  inspConstraints: '제약 조건',
  inspBoolean: '불리언',
  inspBooleanOps: '불리언 연산',
  inspAppearance: '외형',
  inspFill: '채우기',
  inspStroke: '선',
  inspComponent: '컴포넌트',
  inspShape: '도형',
  inspVectorPath: '벡터 경로',
  inspImage: '이미지',
  inspTypography: '타이포그래피',
  inspEffects: '효과',
  inspAddStroke: '선 추가',
  inspRemoveFill: '채우기 제거',
  inspNone: '없음',
  inspMixed: '혼합',
  inspFlipH: '가로 뒤집기',
  inspFlipV: '세로 뒤집기',
  inspAlignLeft: '왼쪽 정렬',
  inspAlignHCenter: '가로 가운데 정렬',
  inspAlignRight: '오른쪽 정렬',
  inspAlignTop: '위쪽 정렬',
  inspAlignVCenter: '세로 가운데 정렬',
  inspAlignBottom: '아래쪽 정렬',
  inspDistH: '가로 간격 균등 배분',
  inspDistV: '세로 간격 균등 배분',
  inspBoolUnion: '합치기',
  inspBoolSubtract: '빼기',
  inspBoolIntersect: '교차',
  inspBoolExclude: '제외',
  inspLeft: '왼쪽',
  inspRight: '오른쪽',
  inspLeftRight: '좌우',
  inspTop: '위',
  inspBottom: '아래',
  inspTopBottom: '상하',
  inspCenter: '가운데',
  inspScale: '비율',
  inspOpacity: '불투명도',
  inspCornerRadius: '모서리 반경',
  inspLayerName: '레이어 이름',
  inspToggleVis: '표시 전환',
  inspToggleLock: '잠금 전환',
  inspDeleteLayer: '레이어 삭제',
  inspNoLayer: '선택된 레이어 없음',
  inspNoLayerHint: '캔버스의 개체를 클릭하거나 Shift를 누른 채 여러 레이어를 선택하세요.',
  inspKeySelect: '선택',
  inspKeyScale: '비율',
  inspKeyFrame: '프레임',
  inspKeyText: '텍스트',

  hintSelect: '클릭하여 선택 · 드래그하여 영역 선택 · 더블클릭으로 진입 · Enter로 경로 편집',
  hintScale: '크기 조절 도구 (K) · 핸들을 드래그해 비율 조절 · V로 선택 복귀',
  hintCreate: '드래그하여 그리기 · Shift 정사각형 · Alt 중심에서 그리기',
  hintShapes: '드래그하여 도형 그리기 · 도형 버튼에 마우스를 올려 더 보기',
  hintFrame: '드래그하여 그리기 또는 감싸기 · 클릭 시 100×100 생성',
  hintLine: '드래그하여 선 그리기 · Shift 45° 고정 · Alt 중심에서 그리기',
  hintText: '클릭하여 입력 · 드래그하여 텍스트 상자 생성',
  hintPen: '클릭으로 모서리 · 드래그로 곡선 · Enter 완료 · Escape 취소',
  hintNodeEdit: '노드 편집 · 가장자리 클릭으로 점 추가 · 점 또는 핸들 드래그 · Escape 종료',

  ebAgentTitle: 'EcoBot 에이전트',
  ebAgentHint: '하나 이상의 AI 제공자를 연결해 Design, EcoMotion, EcoFlow 및 미리보기를 제어하세요. 기본값은 꺼짐입니다.',
  ebEnableLabel: '에이전트 모드 활성화',
  ebEnableDesc: 'EcoBot 패널을 표시하고 작업 공간 자동 도구를 활성화합니다.',
  ebProvidersTitle: '제공자 및 API 키',
  ebProvidersHint: '여러 플랫폼을 추가하고 채팅 패널에서 자유롭게 모델을 전환하세요. 키는 로컬 브라우저에 저장됩니다.',
  ebAddProvider: '+ 제공자 추가',
  ebLocalNoKey: '로컬 · 키 불필요',
  ebActive: '활성',
  ebPlatform: '플랫폼',
  ebSafetyTitle: '안전 및 제한',
  ebSafetyHint: '위험 작업 확인, 단계 제한 및 자동 시각 검토를 설정하세요.',
  ebAutonomyLabel: '안전 및 자율성',
  ebAutonomyDesc: '대량 삭제 전 확인, 읽기 전용 또는 전체 편집 허용.',
  ebAutonomyConfirm: '확인',
  ebAutonomyReadOnly: '읽기 전용',
  ebAutonomyFull: '전체',
  ebStepLimitLabel: '턴당 단계 제한',
  ebStepLimitDesc: '일시 중지 전 EcoBot이 연속 실행할 수 있는 최대 도구 단계입니다.',
  ebVisualReviewLabel: '자동 시각 검토',
  ebVisualReviewDesc: 'EcoBot이 아트보드 스냅샷으로 간격과 대비를 확인하도록 허용합니다.',
  ebResetSettings: 'EcoBot 설정 초기화',

  ebAskPlaceholder: 'EcoBot에게 물어보세요…',
  ebMessageLabel: 'EcoBot에게 메시지 보내기',
  ebOpenChat: 'EcoBot 채팅 열기',
  ebCollapseChat: 'EcoBot 접기',
  ebExpandChat: 'EcoBot 채팅 펼치기',
  ebMinimizeChat: 'EcoBot 최소화',
  ebNewChat: '새 채팅',
  ebHistory: '대화 기록',
  ebSettings: 'EcoBot 설정',
  ebStop: 'EcoBot 중지',
  ebSearchChats: '대화 검색…',
  ebBackToChat: '채팅으로 돌아가기',
  ebDeleteChat: '대화 삭제',
  ebCopyMessage: '메시지 복사',
  ebCopyReply: '답변 복사',
  ebEditResend: '수정 후 재전송',
  ebContinueBuild: '계속 빌드',
  ebSearchModels: '모델 검색 또는 ID 붙여넣기…',
  ebRefreshModels: '사용 가능한 모델 새로고침',
};

const RU: EditorCopy = {
  zoomControls: 'Управление масштабом холста',
  zoomOut: 'Уменьшить',
  zoomIn: 'Увеличить',
  zoomReset: 'Сбросить масштаб до 100%',
  zoomResetTitle: 'Сбросить масштаб до 100% (Shift+0)',
  fitToScreen: 'По размеру экрана',

  canvasTools: 'Инструменты холста',
  toolSelectTitle: 'Выбор / перемещение (V)',
  toolSelectLabel: 'Инструмент выбора',
  toolScaleTitle: 'Пропорциональный масштаб (K)',
  toolScaleLabel: 'Инструмент масштаба',
  toolPanTitle: 'Панорамирование (H)',
  toolPanLabel: 'Рука',
  toolLineTitle: 'Линия (L)',
  toolLineLabel: 'Инструмент линии',
  toolPenTitle: 'Перо (P)',
  toolPenLabel: 'Инструмент пера',
  toolTextTitle: 'Текст (T)',
  toolTextLabel: 'Инструмент текста',
  toolFrameTitle: 'Фрейм (F)',
  toolFrameLabel: 'Инструмент фрейма',
  toolShapesLabel: 'Инструмент фигур',
  toolShapesShort: 'Фигуры',
  toolDragAria: 'Переместить панель инструментов к верхнему, нижнему, левому или правому краю',
  toolDragTitle: 'Перетащите для закрепления панели (сверху, снизу, слева, справа)',

  shortcutsTitle: 'Горячие клавиши',
  shortcutsClose: 'Закрыть список',
  shortcutsGroupTools: 'Инструменты',
  shortcutsGroupFile: 'Файл',
  shortcutsGroupEdit: 'Правка',
  shortcutsGroupObject: 'Объект',
  shortcutsGroupView: 'Вид',
  shortcutsGroupMotion: 'Таймлайн EcoMotion',

  inspTitle: 'Инспектор',
  inspSections: 'Разделы инспектора',
  inspTabDesign: 'Дизайн',
  inspTabPrototype: 'Прототип',
  inspProtoActive: 'Интерактивность прототипа активна',
  inspCollapse: 'Свернуть инспектор',
  inspLayout: 'Макет',
  inspAutoLayout: 'Auto Layout',
  inspLayoutStatus: 'Статус макета',
  inspConstraints: 'Ограничения',
  inspBoolean: 'Булевы операции',
  inspBooleanOps: 'Булевы операции',
  inspAppearance: 'Внешний вид',
  inspFill: 'Заливка',
  inspStroke: 'Обводка',
  inspComponent: 'Компонент',
  inspShape: 'Фигура',
  inspVectorPath: 'Векторный контур',
  inspImage: 'Изображение',
  inspTypography: 'Типографика',
  inspEffects: 'Эффекты',
  inspAddStroke: 'Добавить обводку',
  inspRemoveFill: 'Удалить заливку',
  inspNone: 'Нет',
  inspMixed: 'Смешанно',
  inspFlipH: 'Отразить по горизонтали',
  inspFlipV: 'Отразить по вертикали',
  inspAlignLeft: 'Выровнять по левому краю',
  inspAlignHCenter: 'Выровнять по центру (гориз.)',
  inspAlignRight: 'Выровнять по правому краю',
  inspAlignTop: 'Выровнять по верхнему краю',
  inspAlignVCenter: 'Выровнять по центру (верт.)',
  inspAlignBottom: 'Выровнять по нижнему краю',
  inspDistH: 'Распределить по горизонтали',
  inspDistV: 'Распределить по вертикали',
  inspBoolUnion: 'Объединить',
  inspBoolSubtract: 'Вычесть',
  inspBoolIntersect: 'Пересечь',
  inspBoolExclude: 'Исключить',
  inspLeft: 'Слева',
  inspRight: 'Справа',
  inspLeftRight: 'Слева и справа',
  inspTop: 'Сверху',
  inspBottom: 'Снизу',
  inspTopBottom: 'Сверху и снизу',
  inspCenter: 'По центру',
  inspScale: 'Масштаб',
  inspOpacity: 'Непрозрачность',
  inspCornerRadius: 'Скругление углов',
  inspLayerName: 'Имя слоя',
  inspToggleVis: 'Показать или скрыть',
  inspToggleLock: 'Заблокировать или разблокировать',
  inspDeleteLayer: 'Удалить слой',
  inspNoLayer: 'Слой не выбран',
  inspNoLayerHint: 'Нажмите на любой объект на холсте или удерживайте Shift для выбора нескольких слоёв.',
  inspKeySelect: 'Выбор',
  inspKeyScale: 'Масштаб',
  inspKeyFrame: 'Фрейм',
  inspKeyText: 'Текст',

  hintSelect: 'Клик — выбор · Перетаскивание — рамка · Двойной клик — вход · Enter — правка контура',
  hintScale: 'Масштаб (K) · Тяните маркеры пропорционально · V — возврат к выбору',
  hintCreate: 'Тяните для рисования · Shift — квадрат · Alt — от центра',
  hintShapes: 'Тяните, чтобы нарисовать фигуру · Наведите на Фигуры для выбора',
  hintFrame: 'Тяните для создания или обёртки · Клик создаёт 100×100',
  hintLine: 'Тяните для линии · Shift — 45° · Alt — от центра',
  hintText: 'Клик — ввод текста · Тяните для текстового блока',
  hintPen: 'Клик — угол · Тяните — кривая · Enter — готово · Escape — отмена',
  hintNodeEdit: 'Правка узлов · Клик по ребру добавит точку · Escape — выход',

  ebAgentTitle: 'Агент EcoBot',
  ebAgentHint: 'Подключите одного или нескольких AI-провайдеров для управления Design, EcoMotion, EcoFlow и предпросмотром. По умолчанию выключен.',
  ebEnableLabel: 'Включить режим агента',
  ebEnableDesc: 'Показывает панель EcoBot и включает автоматические инструменты.',
  ebProvidersTitle: 'Провайдеры и API-ключи',
  ebProvidersHint: 'Добавьте несколько платформ и переключайте модели прямо в чате. Ключи хранятся локально.',
  ebAddProvider: '+ Добавить провайдера',
  ebLocalNoKey: 'Локально · без ключа',
  ebActive: 'Активен',
  ebPlatform: 'Платформа',
  ebSafetyTitle: 'Безопасность и лимиты',
  ebSafetyHint: 'Настройте подтверждение опасных действий, лимит шагов и визуальную проверку.',
  ebAutonomyLabel: 'Безопасность и автономность',
  ebAutonomyDesc: 'Спрашивать перед крупным удалением, только чтение или полное редактирование.',
  ebAutonomyConfirm: 'Подтверждение',
  ebAutonomyReadOnly: 'Только чтение',
  ebAutonomyFull: 'Полный',
  ebStepLimitLabel: 'Лимит шагов за ход',
  ebStepLimitDesc: 'Максимум последовательных шагов EcoBot до паузы.',
  ebVisualReviewLabel: 'Автоматический визуальный обзор',
  ebVisualReviewDesc: 'Разрешает EcoBot делать снимки артбордов для проверки отступов и контраста.',
  ebResetSettings: 'Сбросить настройки EcoBot',

  ebAskPlaceholder: 'Спросите EcoBot…',
  ebMessageLabel: 'Сообщение для EcoBot',
  ebOpenChat: 'Открыть чат EcoBot',
  ebCollapseChat: 'Свернуть EcoBot',
  ebExpandChat: 'Развернуть чат EcoBot',
  ebMinimizeChat: 'Свернуть EcoBot',
  ebNewChat: 'Новый чат',
  ebHistory: 'История диалогов',
  ebSettings: 'Настройки EcoBot',
  ebStop: 'Остановить EcoBot',
  ebSearchChats: 'Поиск по диалогам…',
  ebBackToChat: 'Назад к чату',
  ebDeleteChat: 'Удалить диалог',
  ebCopyMessage: 'Копировать сообщение',
  ebCopyReply: 'Копировать ответ',
  ebEditResend: 'Изменить и отправить снова',
  ebContinueBuild: 'Продолжить сборку',
  ebSearchModels: 'Поиск моделей или вставьте ID…',
  ebRefreshModels: 'Обновить доступные модели',
};

export const EDITOR_COPY: Readonly<Record<AppLanguage, EditorCopy>> = {
  en: EN,
  fa: FA,
  ar: AR,
  zh: ZH,
  ko: KO,
  ru: RU,
};

export function getEditorCopy(language: AppLanguage): EditorCopy {
  return EDITOR_COPY[language] ?? EDITOR_COPY.en;
}

export function useEditorI18n(): {
  readonly language: AppLanguage;
  readonly isRtl: boolean;
  readonly dir: 'rtl' | 'ltr';
  readonly e: EditorCopy;
} {
  const [prefs] = useStudioPreferences();
  const language = prefs.language;
  const isRtl = isRtlLanguage(language);
  return {
    language,
    isRtl,
    dir: isRtl ? 'rtl' : 'ltr',
    e: getEditorCopy(language),
  };
}
