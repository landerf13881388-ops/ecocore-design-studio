import {
  isRtlLanguage,
  useStudioPreferences,
  type AppLanguage,
} from './studio-preferences';

/**
 * Localized copy for Prototype (panel + player), EcoMotion (graph editor,
 * timeline bar, export modal), Paint/Color editors, EcoFlow live preview,
 * and remaining EcoBot Settings/Chat controls across all 6 languages.
 */
export interface PanelsCopy {
  // PrototypePanel
  readonly ppTrigger: string;
  readonly ppAction: string;
  readonly ppDelay: string;
  readonly ppKey: string;
  readonly ppDragDir: string;
  readonly ppThreshold: string;
  readonly ppScrollY: string;
  readonly ppWhen: string;
  readonly ppPreserveScroll: string;
  readonly ppOpenEcoFlow: string;
  readonly ppTargetLayer: string;
  readonly ppChooseLayer: string;
  readonly ppVariable: string;
  readonly ppChooseVariable: string;
  readonly ppOperation: string;
  readonly ppValue: string;
  readonly ppTrue: string;
  readonly ppFalse: string;
  readonly ppIfVariable: string;
  readonly ppCompare: string;
  readonly ppDoNothing: string;
  readonly ppTarget: string;
  readonly ppNone: string;
  readonly ppPosition: string;
  readonly ppBackdrop: string;
  readonly ppBlur: string;
  readonly ppOffsetX: string;
  readonly ppOffsetY: string;
  readonly ppCloseOutside: string;
  readonly ppAnimation: string;
  readonly ppDirection: string;
  readonly ppCurve: string;
  readonly ppDuration: string;
  readonly ppInteractions: string;
  readonly ppAddInteraction: string;
  readonly ppRemoveInteraction: string;
  readonly ppFlowStart: string;
  readonly ppAddFlowStart: string;
  readonly ppRemoveFlowStart: string;
  readonly ppFlowEmptyHint: string;
  readonly ppFlowName: string;
  readonly ppScrollBehavior: string;
  readonly ppFoldHeight: string;
  readonly ppStickyOffset: string;
  readonly ppOverflow: string;
  readonly ppProtoSettings: string;
  readonly ppDevice: string;
  readonly ppWidth: string;
  readonly ppHeight: string;
  readonly ppPresentProto: string;
  readonly ppRemoveFlow: string;
  readonly ppAuto: string;
  readonly ppFlows: string;
  readonly ppEmptySelectLayer: string;
  readonly ppEmptyAddArtboard: string;

  // PrototypePlayer
  readonly prPlayerAria: string;
  readonly prActiveFlow: string;
  readonly prBack: string;
  readonly prBackTitle: string;
  readonly prResumeAnim: string;
  readonly prPauseAnim: string;
  readonly prRestart: string;
  readonly prRestartTitle: string;
  readonly prStepperAria: string;
  readonly prPrevScreen: string;
  readonly prNextScreen: string;
  readonly prScaleMode: string;
  readonly prStageBg: string;
  readonly prStageBgTitle: string;
  readonly prFullscreen: string;
  readonly prClose: string;
  readonly prCloseTitle: string;
  readonly prEmptyHint: string;
  readonly prVScroll: string;
  readonly prHScroll: string;

  // EcoMotionGraphEditor
  readonly geModeAria: string;
  readonly geQuickEasing: string;
  readonly geEasyEaseTitle: string;
  readonly geEaseInTitle: string;
  readonly geEaseOutTitle: string;
  readonly geSearchAria: string;
  readonly geSearchPlaceholder: string;
  readonly geNormalizeTitle: string;
  readonly geSelectedOnlyTitle: string;
  readonly geToggleInspectorTitle: string;
  readonly geChannelsAria: string;
  readonly geNoMatchingCurves: string;
  readonly geShowLayerCurves: string;
  readonly geHideLayerCurves: string;
  readonly geCurveSolver: string;
  readonly geBezierCurves: string;
  readonly geSpringPresets: string;
  readonly geStiffness: string;
  readonly geDamping: string;
  readonly geMass: string;

  // MotionTimelineBar
  readonly mtTimelineAria: string;
  readonly mtClipsAria: string;
  readonly mtClipName: string;
  readonly mtAddClip: string;
  readonly mtAddClipTitle: string;
  readonly mtClipShort: string;
  readonly mtClipPresetsAria: string;
  readonly mtActiveTrigger: string;
  readonly mtActiveMode: string;
  readonly mtTrackDirAria: string;
  readonly mtRemoveReturn: string;
  readonly mtAddReturn: string;
  readonly mtFinishEditing: string;
  readonly mtResetPlayhead: string;
  readonly mtResetPlayheadTitle: string;
  readonly mtPrevKf: string;
  readonly mtNextKf: string;
  readonly mtPlayPreview: string;
  readonly mtPausePreview: string;
  readonly mtAddKf: string;
  readonly mtDuplicateKf: string;
  readonly mtKfName: string;
  readonly mtKfTime: string;
  readonly mtKfEasing: string;
  readonly mtBase: string;
  readonly mtDeleteKf: string;

  // EcoMotionExportModal
  readonly exDialogAria: string;
  readonly exTitle: string;
  readonly exCloseAria: string;
  readonly exFormatAria: string;
  readonly exCssHint: string;
  readonly exMotionHint: string;
  readonly exGsapHint: string;
  readonly exLottieHint: string;
  readonly exWebmHint: string;
  readonly exGifHint: string;
  readonly exFrameRate: string;
  readonly exDurationLabel: string;
  readonly exRendering: string;
  readonly exClose: string;
  readonly exCopy: string;
  readonly exCopied: string;
  readonly exDownload: string;
  readonly exRenderDownload: string;

  // Paint / Color / Gradient
  readonly pcFillType: string;
  readonly pcSolid: string;
  readonly pcGradient: string;
  readonly pcFillPreview: string;
  readonly pcFillOpacity: string;
  readonly pcRemoveFill: string;
  readonly pcGradientType: string;
  readonly pcLinear: string;
  readonly pcRadial: string;
  readonly pcAddStop: string;
  readonly pcRemoveStop: string;
  readonly pcColorPicker: string;

  // EcoFlowLivePreviewNode
  readonly efEmptyArtboard: string;
  readonly efNoArtboard: string;
  readonly efLaunchPresent: string;
  readonly efResetPreview: string;
  readonly efResizeNode: string;
  readonly efDragResize: string;

  // EcoBot remaining labels
  readonly ebUse: string;
  readonly ebRemove: string;
  readonly ebNewConnection: string;
  readonly ebConfigure: string;
  readonly ebCancel: string;
  readonly ebConnName: string;
  readonly ebApiKey: string;
  readonly ebShow: string;
  readonly ebHide: string;
  readonly ebClear: string;
  readonly ebLocalServerUrl: string;
  readonly ebBaseUrl: string;
  readonly ebDefaultModelId: string;
  readonly ebTestConn: string;
  readonly ebTesting: string;
  readonly ebTestingConn: string;
  readonly ebSaveConnect: string;
  readonly ebKeySaved: string;
  readonly ebServerReady: string;
  readonly ebNeedsKey: string;
  readonly ebDefaultReady: string;
  readonly ebSuggestedModels: string;
  readonly ebEdit: string;
  readonly ebCopy: string;
  readonly ebCopied: string;
  readonly ebContinue: string;
  readonly ebRetry: string;
  readonly ebRetryContinue: string;
  readonly ebConversations: string;
  readonly ebCurrent: string;
  readonly ebSendMsg: string;
  readonly ebManageProviders: string;
  readonly ebDismissPreview: string;
  readonly ebNoMatchingChats: string;
  readonly ebEmptyChatsHint: string;
  readonly ebSelectModel: string;
}

const EN: PanelsCopy = {
  ppTrigger: 'Trigger',
  ppAction: 'Action',
  ppDelay: 'Delay',
  ppKey: 'Key',
  ppDragDir: 'Drag dir',
  ppThreshold: 'Threshold',
  ppScrollY: 'Scroll Y',
  ppWhen: 'When',
  ppPreserveScroll: 'Preserve scroll position',
  ppOpenEcoFlow: 'Open in EcoFlow',
  ppTargetLayer: 'Target layer',
  ppChooseLayer: 'Choose layer',
  ppVariable: 'Variable',
  ppChooseVariable: 'Choose variable',
  ppOperation: 'Operation',
  ppValue: 'Value',
  ppTrue: 'True',
  ppFalse: 'False',
  ppIfVariable: 'If variable',
  ppCompare: 'Compare',
  ppDoNothing: 'Do nothing',
  ppTarget: 'Target',
  ppNone: 'None',
  ppPosition: 'Position',
  ppBackdrop: 'Backdrop',
  ppBlur: 'Blur',
  ppOffsetX: 'Offset X',
  ppOffsetY: 'Offset Y',
  ppCloseOutside: 'Close on outside click',
  ppAnimation: 'Animation',
  ppDirection: 'Direction',
  ppCurve: 'Curve',
  ppDuration: 'Duration',
  ppInteractions: 'Interactions',
  ppAddInteraction: 'Add interaction',
  ppRemoveInteraction: 'Remove interaction',
  ppFlowStart: 'Flow starting point',
  ppAddFlowStart: 'Add flow starting point',
  ppRemoveFlowStart: 'Remove flow starting point',
  ppFlowEmptyHint: 'Click + to start a presentation flow from this artboard.',
  ppFlowName: 'Flow name',
  ppScrollBehavior: 'Scroll behavior',
  ppFoldHeight: 'Viewport height (Fold)',
  ppStickyOffset: 'Sticky top offset',
  ppOverflow: 'Overflow',
  ppProtoSettings: 'Prototype settings',
  ppDevice: 'Device',
  ppWidth: 'Width',
  ppHeight: 'Height',
  ppPresentProto: 'Present prototype',
  ppRemoveFlow: 'Remove flow',
  ppAuto: 'Auto',
  ppFlows: 'Flows',
  ppEmptySelectLayer: 'Select a layer to add motion or screen interactions.',
  ppEmptyAddArtboard: 'Add an artboard to create interactive prototypes.',

  prPlayerAria: 'Prototype presentation player',
  prActiveFlow: 'Active prototype flow',
  prBack: 'Back',
  prBackTitle: 'Back (Backspace)',
  prResumeAnim: 'Resume animation',
  prPauseAnim: 'Pause animation',
  prRestart: 'Restart',
  prRestartTitle: 'Restart flow (R)',
  prStepperAria: 'Screen stepper',
  prPrevScreen: 'Previous screen',
  prNextScreen: 'Next screen',
  prScaleMode: 'Scale mode',
  prStageBg: 'Stage background',
  prStageBgTitle: 'Switch stage background (Dark / Slate / Light)',
  prFullscreen: 'Toggle fullscreen',
  prClose: 'Close presentation',
  prCloseTitle: 'Close (Esc)',
  prEmptyHint: 'No artboard or frame available to present.',
  prVScroll: 'Vertical scroll',
  prHScroll: 'Horizontal scroll',

  geModeAria: 'Graph editor mode',
  geQuickEasing: 'Quick easing',
  geEasyEaseTitle: 'Easy Ease (F9) — smooth acceleration and deceleration',
  geEaseInTitle: 'Ease In (Shift+F9) — slow start, fast end',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — fast start, smooth settle',
  geSearchAria: 'Search graph channels',
  geSearchPlaceholder: 'Filter curves...',
  geNormalizeTitle: 'Normalize all Value curves to 0-100% height for easy side-by-side comparison',
  geSelectedOnlyTitle: 'Display only selected curve channels',
  geToggleInspectorTitle: 'Toggle Easing & Spring Curve Inspector',
  geChannelsAria: 'Animated curve channels',
  geNoMatchingCurves: 'No matching curves',
  geShowLayerCurves: 'Show layer curves',
  geHideLayerCurves: 'Hide layer curves',
  geCurveSolver: 'Curve solver',
  geBezierCurves: 'Bezier easing curves',
  geSpringPresets: 'Spring presets',
  geStiffness: 'Stiffness',
  geDamping: 'Damping',
  geMass: 'Mass',

  mtTimelineAria: 'Keyframe Motion Timeline',
  mtClipsAria: 'Animation clips',
  mtClipName: 'Clip name',
  mtAddClip: 'Add animation clip',
  mtAddClipTitle: 'Add another animation clip (Hover, Press, Click, Chain, Auto)',
  mtClipShort: 'Clip',
  mtClipPresetsAria: 'New animation clip presets',
  mtActiveTrigger: 'Active clip trigger',
  mtActiveMode: 'Active clip playback mode',
  mtTrackDirAria: 'Motion track direction',
  mtRemoveReturn: 'Remove custom return track',
  mtAddReturn: 'Add custom return track',
  mtFinishEditing: 'Finish editing motion timeline',
  mtResetPlayhead: 'Reset playhead',
  mtResetPlayheadTitle: 'Jump to Start (0ms)',
  mtPrevKf: 'Previous keyframe',
  mtNextKf: 'Next keyframe',
  mtPlayPreview: 'Play motion preview',
  mtPausePreview: 'Pause motion preview',
  mtAddKf: 'Add keyframe',
  mtDuplicateKf: 'Duplicate keyframe',
  mtKfName: 'Keyframe name',
  mtKfTime: 'Keyframe time ms',
  mtKfEasing: 'Keyframe easing',
  mtBase: 'Base',
  mtDeleteKf: 'Delete keyframe',

  exDialogAria: 'Export EcoMotion Animation',
  exTitle: 'Export EcoMotion',
  exCloseAria: 'Close export modal',
  exFormatAria: 'Export format',
  exCssHint: 'Production CSS keyframes with Cubic-Bezier curves & In/Out visibility',
  exMotionHint: 'Ready-to-paste React component using motion/react with springs & delays',
  exGsapHint: 'GSAP 3 master timeline with exact offsets, easing, and autoAlpha In/Out',
  exLottieHint: 'Lottie v5.7.4 vector & layer animation payload',
  exWebmHint: 'Renders each frame directly from the EcoCore 2D engine into a browser-native WebM video.',
  exGifHint: 'Encodes a self-contained looping GIF89a directly in the browser with zero external encoders.',
  exFrameRate: 'Frame rate',
  exDurationLabel: 'Duration',
  exRendering: 'Rendering',
  exClose: 'Close',
  exCopy: 'Copy',
  exCopied: 'Copied',
  exDownload: 'Download',
  exRenderDownload: 'Render & Download',

  pcFillType: 'Fill type',
  pcSolid: 'Solid',
  pcGradient: 'Gradient',
  pcFillPreview: 'Fill preview',
  pcFillOpacity: 'Fill opacity',
  pcRemoveFill: 'Remove fill',
  pcGradientType: 'Gradient type',
  pcLinear: 'Linear',
  pcRadial: 'Radial',
  pcAddStop: 'Click to add a colour stop',
  pcRemoveStop: 'Remove colour stop',
  pcColorPicker: 'Color picker',

  efEmptyArtboard: 'Add an artboard in Design to preview here.',
  efNoArtboard: 'No artboard',
  efLaunchPresent: 'Launch Present mode from this authoritative output stage',
  efResetPreview: 'Reset live preview state',
  efResizeNode: 'Resize live preview node',
  efDragResize: 'Drag to resize preview',

  ebUse: 'Use',
  ebRemove: 'Remove',
  ebNewConnection: 'New Provider Connection',
  ebConfigure: 'Configure',
  ebCancel: 'Cancel',
  ebConnName: 'Connection Name',
  ebApiKey: 'API Key',
  ebShow: 'Show',
  ebHide: 'Hide',
  ebClear: 'Clear',
  ebLocalServerUrl: 'Local Server URL',
  ebBaseUrl: 'Base URL',
  ebDefaultModelId: 'Default Model ID',
  ebTestConn: 'Test connection',
  ebTesting: 'Testing…',
  ebTestingConn: 'Testing connection…',
  ebSaveConnect: 'Save & Connect',
  ebKeySaved: 'Key saved',
  ebServerReady: 'Server default ready',
  ebNeedsKey: 'Needs API key',
  ebDefaultReady: 'Default ready',
  ebSuggestedModels: 'Suggested models',
  ebEdit: 'Edit',
  ebCopy: 'Copy',
  ebCopied: 'Copied',
  ebContinue: 'Continue',
  ebRetry: 'Retry',
  ebRetryContinue: 'Retry & continue',
  ebConversations: 'Conversations',
  ebCurrent: 'Current',
  ebSendMsg: 'Send message',
  ebManageProviders: 'Manage providers & API keys…',
  ebDismissPreview: 'Dismiss preview',
  ebNoMatchingChats: 'No conversations match your search.',
  ebEmptyChatsHint: 'Your conversations are saved here automatically so you can switch back anytime.',
  ebSelectModel: 'Select AI model',
};

const FA: PanelsCopy = {
  ppTrigger: 'رویداد شروع',
  ppAction: 'عمل',
  ppDelay: 'تأخیر',
  ppKey: 'کلید',
  ppDragDir: 'جهت کشیدن',
  ppThreshold: 'آستانه',
  ppScrollY: 'اسکرول عمودی',
  ppWhen: 'زمان',
  ppPreserveScroll: 'حفظ موقعیت اسکرول',
  ppOpenEcoFlow: 'باز کردن در EcoFlow',
  ppTargetLayer: 'لایه مقصد',
  ppChooseLayer: 'انتخاب لایه',
  ppVariable: 'متغیر',
  ppChooseVariable: 'انتخاب متغیر',
  ppOperation: 'عملیات',
  ppValue: 'مقدار',
  ppTrue: 'درست',
  ppFalse: 'نادرست',
  ppIfVariable: 'اگر متغیر',
  ppCompare: 'مقایسه',
  ppDoNothing: 'بدون عمل',
  ppTarget: 'مقصد',
  ppNone: 'هیچ‌کدام',
  ppPosition: 'موقعیت',
  ppBackdrop: 'پس‌زمینه',
  ppBlur: 'تاری',
  ppOffsetX: 'جابه جایی X',
  ppOffsetY: 'جابه‌جایی Y',
  ppCloseOutside: 'بستن با کلیک بیرون',
  ppAnimation: 'انیمیشن',
  ppDirection: 'جهت',
  ppCurve: 'منحنی',
  ppDuration: 'مدت‌زمان',
  ppInteractions: 'تعامل‌ها',
  ppAddInteraction: 'افزودن تعامل',
  ppRemoveInteraction: 'حذف تعامل',
  ppFlowStart: 'نقطه شروع جریان',
  ppAddFlowStart: 'افزودن نقطه شروع جریان',
  ppRemoveFlowStart: 'حذف نقطه شروع جریان',
  ppFlowEmptyHint: 'برای شروع جریان نمایش از این آرتبورد روی + کلیک کنید.',
  ppFlowName: 'نام جریان',
  ppScrollBehavior: 'رفتار اسکرول',
  ppFoldHeight: 'ارتفاع دید (Fold)',
  ppStickyOffset: 'فاصله چسبان از بالا',
  ppOverflow: 'سرریز',
  ppProtoSettings: 'تنظیمات پروتوتایپ',
  ppDevice: 'دستگاه',
  ppWidth: 'عرض',
  ppHeight: 'ارتفاع',
  ppPresentProto: 'نمایش پروتوتایپ',
  ppRemoveFlow: 'حذف جریان',
  ppAuto: 'خودکار',
  ppFlows: 'جریان‌ها',
  ppEmptySelectLayer: 'برای افزودن انیمیشن یا تعامل صفحه، یک لایه را انتخاب کنید.',
  ppEmptyAddArtboard: 'برای ساخت پروتوتایپ تعاملی، یک آرتبورد اضافه کنید.',

  prPlayerAria: 'پخش‌کننده پروتوتایپ',
  prActiveFlow: 'جریان فعال پروتوتایپ',
  prBack: 'بازگشت',
  prBackTitle: 'بازگشت (Backspace)',
  prResumeAnim: 'ادامه انیمیشن',
  prPauseAnim: 'توقف انیمیشن',
  prRestart: 'شروع مجدد',
  prRestartTitle: 'شروع مجدد جریان (R)',
  prStepperAria: 'جابه‌جایی بین صفحه‌ها',
  prPrevScreen: 'صفحه قبلی',
  prNextScreen: 'صفحه بعدی',
  prScaleMode: 'حالت مقیاس',
  prStageBg: 'پس‌زمینه صحنه',
  prStageBgTitle: 'تغییر پس‌زمینه صحنه (تیره / خاکستری / روشن)',
  prFullscreen: 'تمام‌صفحه',
  prClose: 'بستن نمایش',
  prCloseTitle: 'بستن (Esc)',
  prEmptyHint: 'هیچ آرتبورد یا فریمی برای نمایش موجود نیست.',
  prVScroll: 'اسکرول عمودی',
  prHScroll: 'اسکرول افقی',

  geModeAria: 'حالت ویرایشگر گراف',
  geQuickEasing: 'شتاب‌دهی سریع',
  geEasyEaseTitle: 'Easy Ease (F9) — شتاب‌گیری و توقف نرم',
  geEaseInTitle: 'Ease In (Shift+F9) — شروع آرام، پایان سریع',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — شروع سریع، توقف نرم',
  geSearchAria: 'جستجو در کانال‌های گراف',
  geSearchPlaceholder: 'فیلتر منحنی‌ها...',
  geNormalizeTitle: 'نرمال‌سازی تمام منحنی‌ها بین ۰ تا ۱۰۰٪ برای مقایسه آسان',
  geSelectedOnlyTitle: 'نمایش فقط کانال‌های انتخاب‌شده',
  geToggleInspectorTitle: 'نمایش یا پنهان‌کردن تنظیمات منحنی و فنر',
  geChannelsAria: 'کانال‌های انیمیشن‌دار',
  geNoMatchingCurves: 'منحنی مطابقی یافت نشد',
  geShowLayerCurves: 'نمایش منحنی‌های لایه',
  geHideLayerCurves: 'مخفی‌کردن منحنی‌های لایه',
  geCurveSolver: 'نوع محاسبه منحنی',
  geBezierCurves: 'منحنی‌های Bezier',
  geSpringPresets: 'الگوهای فنری',
  geStiffness: 'سفتی',
  geDamping: 'میرایی',
  geMass: 'جرم',

  mtTimelineAria: 'تایم‌لاین فریم‌های کلیدی',
  mtClipsAria: 'کلیپ‌های انیمیشن',
  mtClipName: 'نام کلیپ',
  mtAddClip: 'افزودن کلیپ انیمیشن',
  mtAddClipTitle: 'افزودن کلیپ دیگر (Hover, Press, Click, Chain, Auto)',
  mtClipShort: 'کلیپ',
  mtClipPresetsAria: 'الگوهای کلیپ جدید',
  mtActiveTrigger: 'رویداد شروع کلیپ فعال',
  mtActiveMode: 'حالت پخش کلیپ فعال',
  mtTrackDirAria: 'جهت مسیر انیمیشن',
  mtRemoveReturn: 'حذف مسیر برگشت سفارشی',
  mtAddReturn: 'افزودن مسیر برگشت سفارشی',
  mtFinishEditing: 'پایان ویرایش تایم‌لاین',
  mtResetPlayhead: 'بازگشت به ابتدا',
  mtResetPlayheadTitle: 'پرش به ابتدا (0ms)',
  mtPrevKf: 'فریم کلیدی قبلی',
  mtNextKf: 'فریم کلیدی بعدی',
  mtPlayPreview: 'پخش پیش‌نمایش',
  mtPausePreview: 'توقف پیش‌نمایش',
  mtAddKf: 'افزودن فریم کلیدی',
  mtDuplicateKf: 'تکثیر فریم کلیدی',
  mtKfName: 'نام فریم کلیدی',
  mtKfTime: 'زمان فریم کلیدی (ms)',
  mtKfEasing: 'منحنی فریم کلیدی',
  mtBase: 'پایه',
  mtDeleteKf: 'حذف فریم کلیدی',

  exDialogAria: 'خروجی انیمیشن EcoMotion',
  exTitle: 'خروجی EcoMotion',
  exCloseAria: 'بستن پنجره خروجی',
  exFormatAria: 'فرمت خروجی',
  exCssHint: 'کد CSS آماده با منحنی‌های Cubic-Bezier و نمایش ورود/خروج',
  exMotionHint: 'کامپوننت آماده React با motion/react همراه با فنرها و تأخیرها',
  exGsapHint: 'تایم‌لاین GSAP 3 با زمان‌بندی دقیق، easing و autoAlpha',
  exLottieHint: 'خروجی وکتور و لایه Lottie نسخه v5.7.4',
  exWebmHint: 'تمام فریم‌ها مستقیماً از موتور ۲بعدی EcoCore به ویدئوی WebM تبدیل می‌شوند.',
  exGifHint: 'ساخت مستقیم GIF89a حلقه‌ای درون مرورگر بدون ابزار خارجی.',
  exFrameRate: 'نرخ فریم',
  exDurationLabel: 'مدت‌زمان',
  exRendering: 'در حال رندر',
  exClose: 'بستن',
  exCopy: 'کپی',
  exCopied: 'کپی شد',
  exDownload: 'دانلود',
  exRenderDownload: 'رندر و دانلود',

  pcFillType: 'نوع رنگ پرکننده',
  pcSolid: 'تک‌رنگ',
  pcGradient: 'گرادینت',
  pcFillPreview: 'پیش‌نمایش رنگ',
  pcFillOpacity: 'شفافیت رنگ',
  pcRemoveFill: 'حذف رنگ',
  pcGradientType: 'نوع گرادینت',
  pcLinear: 'خطی',
  pcRadial: 'شعاعی',
  pcAddStop: 'برای افزودن نقطه رنگ کلیک کنید',
  pcRemoveStop: 'حذف نقطه رنگ',
  pcColorPicker: 'انتخاب‌گر رنگ',

  efEmptyArtboard: 'یک آرتبورد در Design اضافه کنید تا اینجا پیش‌نمایش شود.',
  efNoArtboard: 'بدون آرتبورد',
  efLaunchPresent: 'اجرای حالت Present از این صحنه خروجی',
  efResetPreview: 'بازنشانی پیش‌نمایش زنده',
  efResizeNode: 'تغییر اندازه نود پیش‌نمایش',
  efDragResize: 'برای تغییر اندازه بکشید',

  ebUse: 'استفاده',
  ebRemove: 'حذف',
  ebNewConnection: 'اتصال سرویس جدید',
  ebConfigure: 'تنظیم',
  ebCancel: 'انصراف',
  ebConnName: 'نام اتصال',
  ebApiKey: 'کلید API',
  ebShow: 'نمایش',
  ebHide: 'مخفی',
  ebClear: 'پاک کردن',
  ebLocalServerUrl: 'آدرس سرور محلی',
  ebBaseUrl: 'آدرس پایه (Base URL)',
  ebDefaultModelId: 'شناسه مدل پیش‌فرض',
  ebTestConn: 'تست اتصال',
  ebTesting: 'در حال تست…',
  ebTestingConn: 'در حال بررسی اتصال…',
  ebSaveConnect: 'ذخیره و اتصال',
  ebKeySaved: 'کلید ذخیره شد',
  ebServerReady: 'کلید پیش‌فرض سرور آماده',
  ebNeedsKey: 'نیاز به کلید API',
  ebDefaultReady: 'آماده پیش‌فرض',
  ebSuggestedModels: 'مدل‌های پیشنهادی',
  ebEdit: 'ویرایش',
  ebCopy: 'کپی',
  ebCopied: 'کپی شد',
  ebContinue: 'ادامه',
  ebRetry: 'تلاش مجدد',
  ebRetryContinue: 'تلاش مجدد و ادامه',
  ebConversations: 'گفتگوها',
  ebCurrent: 'فعلی',
  ebSendMsg: 'ارسال پیام',
  ebManageProviders: 'مدیریت سرویس‌دهنده‌ها و کلیدهای API…',
  ebDismissPreview: 'بستن پیش‌نمایش',
  ebNoMatchingChats: 'گفتگویی با این جستجو پیدا نشد.',
  ebEmptyChatsHint: 'گفتگوهای شما به‌صورت خودکار اینجا ذخیره می‌شوند تا هر زمان خواستید برگردید.',
  ebSelectModel: 'انتخاب مدل هوش مصنوعی',
};

const AR: PanelsCopy = {
  ppTrigger: 'المشغّل',
  ppAction: 'الإجراء',
  ppDelay: 'التأخير',
  ppKey: 'المفتاح',
  ppDragDir: 'اتجاه السحب',
  ppThreshold: 'الحد',
  ppScrollY: 'التمرير العمودي',
  ppWhen: 'متى',
  ppPreserveScroll: 'الحفاظ على موضع التمرير',
  ppOpenEcoFlow: 'فتح في EcoFlow',
  ppTargetLayer: 'الطبقة المستهدفة',
  ppChooseLayer: 'اختر طبقة',
  ppVariable: 'المتغير',
  ppChooseVariable: 'اختر متغيرًا',
  ppOperation: 'العملية',
  ppValue: 'القيمة',
  ppTrue: 'صحيح',
  ppFalse: 'خطأ',
  ppIfVariable: 'إذا كان المتغير',
  ppCompare: 'مقارنة',
  ppDoNothing: 'بلا إجراء',
  ppTarget: 'الهدف',
  ppNone: 'بلا',
  ppPosition: 'الموضع',
  ppBackdrop: 'الخلفية',
  ppBlur: 'التمويه',
  ppOffsetX: 'الإزاحة X',
  ppOffsetY: 'الإزاحة Y',
  ppCloseOutside: 'إغلاق عند النقر بالخارج',
  ppAnimation: 'الحركة',
  ppDirection: 'الاتجاه',
  ppCurve: 'المنحنى',
  ppDuration: 'المدة',
  ppInteractions: 'التفاعلات',
  ppAddInteraction: 'إضافة تفاعل',
  ppRemoveInteraction: 'حذف التفاعل',
  ppFlowStart: 'نقطة بدء التدفق',
  ppAddFlowStart: 'إضافة نقطة بدء التدفق',
  ppRemoveFlowStart: 'حذف نقطة بدء التدفق',
  ppFlowEmptyHint: 'انقر + لبدء تدفق عرض من هذه اللوحة.',
  ppFlowName: 'اسم التدفق',
  ppScrollBehavior: 'سلوك التمرير',
  ppFoldHeight: 'ارتفاع العرض (Fold)',
  ppStickyOffset: 'إزاحة التثبيت العلوي',
  ppOverflow: 'الفائض',
  ppProtoSettings: 'إعدادات النموذج الأولي',
  ppDevice: 'الجهاز',
  ppWidth: 'العرض',
  ppHeight: 'الارتفاع',
  ppPresentProto: 'عرض النموذج الأولي',
  ppRemoveFlow: 'حذف التدفق',
  ppAuto: 'تلقائي',
  ppFlows: 'التدفقات',
  ppEmptySelectLayer: 'حدد طبقة لإضافة الحركة أو تفاعلات الشاشة.',
  ppEmptyAddArtboard: 'أضف لوح عمل لإنشاء نماذج أولية تفاعلية.',

  prPlayerAria: 'مشغّل النموذج الأولي',
  prActiveFlow: 'التدفق النشط',
  prBack: 'رجوع',
  prBackTitle: 'رجوع (Backspace)',
  prResumeAnim: 'استئناف الحركة',
  prPauseAnim: 'إيقاف الحركة مؤقتًا',
  prRestart: 'إعادة التشغيل',
  prRestartTitle: 'إعادة تشغيل التدفق (R)',
  prStepperAria: 'التنقل بين الشاشات',
  prPrevScreen: 'الشاشة السابقة',
  prNextScreen: 'الشاشة التالية',
  prScaleMode: 'وضع المقياس',
  prStageBg: 'خلفية المسرح',
  prStageBgTitle: 'تغيير خلفية المسرح (داكن / رمادي / فاتح)',
  prFullscreen: 'ملء الشاشة',
  prClose: 'إغلاق العرض',
  prCloseTitle: 'إغلاق (Esc)',
  prEmptyHint: 'لا توجد لوحة أو إطار متاح للعرض.',
  prVScroll: 'تمرير عمودي',
  prHScroll: 'تمرير أفقي',

  geModeAria: 'وضع محرر المنحنيات',
  geQuickEasing: 'تسارع سريع',
  geEasyEaseTitle: 'Easy Ease (F9) — تسارع وتباطؤ سلسان',
  geEaseInTitle: 'Ease In (Shift+F9) — بداية بطيئة، نهاية سريعة',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — بداية سريعة، توقف سلس',
  geSearchAria: 'البحث في قنوات المنحنى',
  geSearchPlaceholder: 'تصفية المنحنيات...',
  geNormalizeTitle: 'توحيد جميع المنحنيات إلى 0-100% للمقارنة السهلة',
  geSelectedOnlyTitle: 'عرض القنوات المحددة فقط',
  geToggleInspectorTitle: 'إظهار أو إخفاء فاحص المنحنيات والنوابض',
  geChannelsAria: 'قنوات المنحنى المتحركة',
  geNoMatchingCurves: 'لا توجد منحنيات مطابقة',
  geShowLayerCurves: 'إظهار منحنيات الطبقة',
  geHideLayerCurves: 'إخفاء منحنيات الطبقة',
  geCurveSolver: 'نوع المنحنى',
  geBezierCurves: 'منحنيات Bezier',
  geSpringPresets: 'إعدادات النابض',
  geStiffness: 'الصلابة',
  geDamping: 'التخميد',
  geMass: 'الكتلة',

  mtTimelineAria: 'الخط الزمني للإطارات المفتاحية',
  mtClipsAria: 'مقاطع الحركة',
  mtClipName: 'اسم المقطع',
  mtAddClip: 'إضافة مقطع حركة',
  mtAddClipTitle: 'إضافة مقطع حركة آخر (Hover, Press, Click, Chain, Auto)',
  mtClipShort: 'مقطع',
  mtClipPresetsAria: 'أنماط المقطع الجديد',
  mtActiveTrigger: 'مشغّل المقطع النشط',
  mtActiveMode: 'وضع تشغيل المقطع النشط',
  mtTrackDirAria: 'اتجاه مسار الحركة',
  mtRemoveReturn: 'حذف مسار العودة المخصص',
  mtAddReturn: 'إضافة مسار عودة مخصص',
  mtFinishEditing: 'إنهاء تعديل الخط الزمني',
  mtResetPlayhead: 'إعادة المؤشر للبداية',
  mtResetPlayheadTitle: 'الانتقال للبداية (0ms)',
  mtPrevKf: 'الإطار المفتاحي السابق',
  mtNextKf: 'الإطار المفتاحي التالي',
  mtPlayPreview: 'تشغيل المعاينة',
  mtPausePreview: 'إيقاف المعاينة',
  mtAddKf: 'إضافة إطار مفتاحي',
  mtDuplicateKf: 'نسخ الإطار المفتاحي',
  mtKfName: 'اسم الإطار المفتاحي',
  mtKfTime: 'وقت الإطار المفتاحي (ms)',
  mtKfEasing: 'منحنى الإطار المفتاحي',
  mtBase: 'أساسي',
  mtDeleteKf: 'حذف الإطار المفتاحي',

  exDialogAria: 'تصدير حركة EcoMotion',
  exTitle: 'تصدير EcoMotion',
  exCloseAria: 'إغلاق نافذة التصدير',
  exFormatAria: 'صيغة التصدير',
  exCssHint: 'كود CSS جاهز مع منحنيات Cubic-Bezier وإظهار الدخول/الخروج',
  exMotionHint: 'مكوّن React جاهز باستخدام motion/react مع النوابض والتأخير',
  exGsapHint: 'خط زمني GSAP 3 بتوقيت دقيق و autoAlpha',
  exLottieHint: 'حزمة Lottie v5.7.4 للمتجهات والطبقات',
  exWebmHint: 'يصوّر كل إطار مباشرة من محرك EcoCore إلى فيديو WebM.',
  exGifHint: 'يُنشئ ملف GIF89a حلقي مباشرة في المتصفح بدون أدوات خارجية.',
  exFrameRate: 'معدل الإطارات',
  exDurationLabel: 'المدة',
  exRendering: 'جارٍ التصيير',
  exClose: 'إغلاق',
  exCopy: 'نسخ',
  exCopied: 'تم النسخ',
  exDownload: 'تنزيل',
  exRenderDownload: 'تصيير وتنزيل',

  pcFillType: 'نوع التعبئة',
  pcSolid: 'لون ثابت',
  pcGradient: 'تدرّج',
  pcFillPreview: 'معاينة التعبئة',
  pcFillOpacity: 'شفافية التعبئة',
  pcRemoveFill: 'إزالة التعبئة',
  pcGradientType: 'نوع التدرّج',
  pcLinear: 'خطي',
  pcRadial: 'دائري',
  pcAddStop: 'انقر لإضافة نقطة لون',
  pcRemoveStop: 'إزالة نقطة اللون',
  pcColorPicker: 'منتقي الألوان',

  efEmptyArtboard: 'أضف لوحة في Design للمعاينة هنا.',
  efNoArtboard: 'بلا لوحة',
  efLaunchPresent: 'تشغيل وضع Present من هذه المنصة',
  efResetPreview: 'إعادة ضبط المعاينة المباشرة',
  efResizeNode: 'تغيير حجم عقدة المعاينة',
  efDragResize: 'اسحب لتغيير حجم المعاينة',

  ebUse: 'استخدام',
  ebRemove: 'إزالة',
  ebNewConnection: 'اتصال مزوّد جديد',
  ebConfigure: 'إعداد',
  ebCancel: 'إلغاء',
  ebConnName: 'اسم الاتصال',
  ebApiKey: 'مفتاح API',
  ebShow: 'إظهار',
  ebHide: 'إخفاء',
  ebClear: 'مسح',
  ebLocalServerUrl: 'عنوان الخادم المحلي',
  ebBaseUrl: 'عنوان Base URL',
  ebDefaultModelId: 'معرّف النموذج الافتراضي',
  ebTestConn: 'اختبار الاتصال',
  ebTesting: 'جارٍ الاختبار…',
  ebTestingConn: 'جارٍ اختبار الاتصال…',
  ebSaveConnect: 'حفظ واتصال',
  ebKeySaved: 'تم حفظ المفتاح',
  ebServerReady: 'مفتاح الخادم جاهز',
  ebNeedsKey: 'يحتاج مفتاح API',
  ebDefaultReady: 'جاهز افتراضيًا',
  ebSuggestedModels: 'النماذج المقترحة',
  ebEdit: 'تعديل',
  ebCopy: 'نسخ',
  ebCopied: 'تم النسخ',
  ebContinue: 'متابعة',
  ebRetry: 'إعادة المحاولة',
  ebRetryContinue: 'إعادة المحاولة والمتابعة',
  ebConversations: 'المحادثات',
  ebCurrent: 'الحالية',
  ebSendMsg: 'إرسال الرسالة',
  ebManageProviders: 'إدارة المزوّدين ومفاتيح API…',
  ebDismissPreview: 'إخفاء المعاينة',
  ebNoMatchingChats: 'لا توجد محادثات مطابقة لبحثك.',
  ebEmptyChatsHint: 'تُحفظ محادثاتك تلقائيًا هنا للعودة إليها في أي وقت.',
  ebSelectModel: 'اختيار نموذج الذكاء الاصطناعي',
};

const ZH: PanelsCopy = {
  ppTrigger: '触发器',
  ppAction: '动作',
  ppDelay: '延迟',
  ppKey: '按键',
  ppDragDir: '拖动方向',
  ppThreshold: '阈值',
  ppScrollY: '垂直滚动',
  ppWhen: '时机',
  ppPreserveScroll: '保留滚动位置',
  ppOpenEcoFlow: '在 EcoFlow 中打开',
  ppTargetLayer: '目标图层',
  ppChooseLayer: '选择图层',
  ppVariable: '变量',
  ppChooseVariable: '选择变量',
  ppOperation: '操作',
  ppValue: '值',
  ppTrue: '真',
  ppFalse: '假',
  ppIfVariable: '如果变量',
  ppCompare: '比较',
  ppDoNothing: '无操作',
  ppTarget: '目标',
  ppNone: '无',
  ppPosition: '位置',
  ppBackdrop: '背景',
  ppBlur: '模糊',
  ppOffsetX: '偏移 X',
  ppOffsetY: '偏移 Y',
  ppCloseOutside: '点击外部关闭',
  ppAnimation: '动画',
  ppDirection: '方向',
  ppCurve: '曲线',
  ppDuration: '时长',
  ppInteractions: '交互',
  ppAddInteraction: '添加交互',
  ppRemoveInteraction: '移除交互',
  ppFlowStart: '流程起点',
  ppAddFlowStart: '添加流程起点',
  ppRemoveFlowStart: '移除流程起点',
  ppFlowEmptyHint: '点击 + 从该画板开始演示流程。',
  ppFlowName: '流程名称',
  ppScrollBehavior: '滚动行为',
  ppFoldHeight: '视口高度 (Fold)',
  ppStickyOffset: '吸顶偏移',
  ppOverflow: '溢出',
  ppProtoSettings: '原型设置',
  ppDevice: '设备',
  ppWidth: '宽度',
  ppHeight: '高度',
  ppPresentProto: '演示原型',
  ppRemoveFlow: '删除流程',
  ppAuto: '自动',
  ppFlows: '流程',
  ppEmptySelectLayer: '选择一个图层以添加动效或页面交互。',
  ppEmptyAddArtboard: '添加画板以创建交互式原型。',

  prPlayerAria: '原型演示播放器',
  prActiveFlow: '当前原型流程',
  prBack: '返回',
  prBackTitle: '返回 (Backspace)',
  prResumeAnim: '继续动画',
  prPauseAnim: '暂停动画',
  prRestart: '重新开始',
  prRestartTitle: '重新开始流程 (R)',
  prStepperAria: '页面切换',
  prPrevScreen: '上一页',
  prNextScreen: '下一页',
  prScaleMode: '缩放模式',
  prStageBg: '舞台背景',
  prStageBgTitle: '切换舞台背景（深色 / 灰蓝 / 浅色）',
  prFullscreen: '切换全屏',
  prClose: '关闭演示',
  prCloseTitle: '关闭 (Esc)',
  prEmptyHint: '没有可演示的画板或画框。',
  prVScroll: '垂直滚动',
  prHScroll: '水平滚动',

  geModeAria: '曲线编辑器模式',
  geQuickEasing: '快速缓动',
  geEasyEaseTitle: 'Easy Ease (F9) — 平滑加减速',
  geEaseInTitle: 'Ease In (Shift+F9) — 慢起快止',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — 快起慢止',
  geSearchAria: '搜索曲线通道',
  geSearchPlaceholder: '筛选曲线...',
  geNormalizeTitle: '将所有数值曲线归一化至 0-100% 以便对比',
  geSelectedOnlyTitle: '仅显示选中通道曲线',
  geToggleInspectorTitle: '切换缓动与弹簧曲线检查器',
  geChannelsAria: '动画曲线通道',
  geNoMatchingCurves: '没有匹配的曲线',
  geShowLayerCurves: '显示图层曲线',
  geHideLayerCurves: '隐藏图层曲线',
  geCurveSolver: '曲线求解器',
  geBezierCurves: '贝塞尔缓动曲线',
  geSpringPresets: '弹簧预设',
  geStiffness: '刚度',
  geDamping: '阻尼',
  geMass: '质量',

  mtTimelineAria: '关键帧动效时间轴',
  mtClipsAria: '动画片段',
  mtClipName: '片段名称',
  mtAddClip: '添加动画片段',
  mtAddClipTitle: '添加其他动画片段 (Hover, Press, Click, Chain, Auto)',
  mtClipShort: '片段',
  mtClipPresetsAria: '新片段预设',
  mtActiveTrigger: '当前片段触发器',
  mtActiveMode: '当前片段播放模式',
  mtTrackDirAria: '动画轨道方向',
  mtRemoveReturn: '移除自定义返回轨',
  mtAddReturn: '添加自定义返回轨',
  mtFinishEditing: '完成时间轴编辑',
  mtResetPlayhead: '重置播放头',
  mtResetPlayheadTitle: '跳回开头 (0ms)',
  mtPrevKf: '上一个关键帧',
  mtNextKf: '下一个关键帧',
  mtPlayPreview: '播放预览',
  mtPausePreview: '暂停预览',
  mtAddKf: '添加关键帧',
  mtDuplicateKf: '复制关键帧',
  mtKfName: '关键帧名称',
  mtKfTime: '关键帧时间 ms',
  mtKfEasing: '关键帧缓动',
  mtBase: '基准',
  mtDeleteKf: '删除关键帧',

  exDialogAria: '导出 EcoMotion 动画',
  exTitle: '导出 EcoMotion',
  exCloseAria: '关闭导出窗口',
  exFormatAria: '导出格式',
  exCssHint: '包含 Cubic-Bezier 曲线与显隐控制的 CSS 关键帧',
  exMotionHint: '可直接粘贴的 motion/react 组件（含弹簧与延迟）',
  exGsapHint: '精确偏移与缓动的 GSAP 3 时间轴代码',
  exLottieHint: 'Lottie v5.7.4 矢量与图层动画数据',
  exWebmHint: '由 EcoCore 2D 引擎逐帧渲染为浏览器原生 WebM 视频。',
  exGifHint: '在浏览器内直接编码循环 GIF89a，无需外部工具。',
  exFrameRate: '帧率',
  exDurationLabel: '时长',
  exRendering: '正在渲染',
  exClose: '关闭',
  exCopy: '复制',
  exCopied: '已复制',
  exDownload: '下载',
  exRenderDownload: '渲染并下载',

  pcFillType: '填充类型',
  pcSolid: '纯色',
  pcGradient: '渐变',
  pcFillPreview: '填充预览',
  pcFillOpacity: '填充不透明度',
  pcRemoveFill: '移除填充',
  pcGradientType: '渐变类型',
  pcLinear: '线性',
  pcRadial: '径向',
  pcAddStop: '点击添加色标',
  pcRemoveStop: '移除色标',
  pcColorPicker: '颜色选择器',

  efEmptyArtboard: '请在 Design 中添加画板以在此预览。',
  efNoArtboard: '无画板',
  efLaunchPresent: '从此输出舞台启动 Present 模式',
  efResetPreview: '重置实时预览状态',
  efResizeNode: '调整实时预览节点大小',
  efDragResize: '拖动以调整预览大小',

  ebUse: '使用',
  ebRemove: '移除',
  ebNewConnection: '新提供商连接',
  ebConfigure: '配置',
  ebCancel: '取消',
  ebConnName: '连接名称',
  ebApiKey: 'API 密钥',
  ebShow: '显示',
  ebHide: '隐藏',
  ebClear: '清除',
  ebLocalServerUrl: '本地服务地址',
  ebBaseUrl: '基础地址 (Base URL)',
  ebDefaultModelId: '默认模型 ID',
  ebTestConn: '测试连接',
  ebTesting: '测试中…',
  ebTestingConn: '正在测试连接…',
  ebSaveConnect: '保存并连接',
  ebKeySaved: '密钥已保存',
  ebServerReady: '服务器默认就绪',
  ebNeedsKey: '需要 API 密钥',
  ebDefaultReady: '默认就绪',
  ebSuggestedModels: '推荐模型',
  ebEdit: '编辑',
  ebCopy: '复制',
  ebCopied: '已复制',
  ebContinue: '继续',
  ebRetry: '重试',
  ebRetryContinue: '重试并继续',
  ebConversations: '对话',
  ebCurrent: '当前',
  ebSendMsg: '发送消息',
  ebManageProviders: '管理提供商与 API 密钥…',
  ebDismissPreview: '关闭预览',
  ebNoMatchingChats: '没有匹配搜索的对话。',
  ebEmptyChatsHint: '您的对话会自动保存在这里，方便随时切换回来。',
  ebSelectModel: '选择 AI 模型',
};

const KO: PanelsCopy = {
  ppTrigger: '트리거',
  ppAction: '액션',
  ppDelay: '지연',
  ppKey: '키',
  ppDragDir: '드래그 방향',
  ppThreshold: '임계값',
  ppScrollY: '세로 스크롤',
  ppWhen: '시점',
  ppPreserveScroll: '스크롤 위치 유지',
  ppOpenEcoFlow: 'EcoFlow에서 열기',
  ppTargetLayer: '대상 레이어',
  ppChooseLayer: '레이어 선택',
  ppVariable: '변수',
  ppChooseVariable: '변수 선택',
  ppOperation: '연산',
  ppValue: '값',
  ppTrue: '참',
  ppFalse: '거짓',
  ppIfVariable: '변수 조건',
  ppCompare: '비교',
  ppDoNothing: '동작 없음',
  ppTarget: '대상',
  ppNone: '없음',
  ppPosition: '위치',
  ppBackdrop: '배경',
  ppBlur: '흐림',
  ppOffsetX: '오프셋 X',
  ppOffsetY: '오프셋 Y',
  ppCloseOutside: '외부 클릭 시 닫기',
  ppAnimation: '애니메이션',
  ppDirection: '방향',
  ppCurve: '곡선',
  ppDuration: '지속 시간',
  ppInteractions: '인터랙션',
  ppAddInteraction: '인터랙션 추가',
  ppRemoveInteraction: '인터랙션 제거',
  ppFlowStart: '플로우 시작점',
  ppAddFlowStart: '플로우 시작점 추가',
  ppRemoveFlowStart: '플로우 시작점 제거',
  ppFlowEmptyHint: '+를 클릭해 이 아트보드에서 프레젠테이션 플로우를 시작하세요.',
  ppFlowName: '플로우 이름',
  ppScrollBehavior: '스크롤 동작',
  ppFoldHeight: '뷰포트 높이 (Fold)',
  ppStickyOffset: '고정 상단 오프셋',
  ppOverflow: '오버플로',
  ppProtoSettings: '프로토타입 설정',
  ppDevice: '기기',
  ppWidth: '너비',
  ppHeight: '높이',
  ppPresentProto: '프로토타입 미리보기',
  ppRemoveFlow: '플로우 제거',
  ppAuto: '자동',
  ppFlows: '플로우',
  ppEmptySelectLayer: '레이어를 선택해 모션이나 화면 인터랙션을 추가하세요.',
  ppEmptyAddArtboard: '인터랙티브 프로토타입을 만들려면 아트보드를 추가하세요.',

  prPlayerAria: '프로토타입 플레이어',
  prActiveFlow: '활성 프로토타입 플로우',
  prBack: '뒤로',
  prBackTitle: '뒤로 (Backspace)',
  prResumeAnim: '애니메이션 재개',
  prPauseAnim: '애니메이션 일시정지',
  prRestart: '다시 시작',
  prRestartTitle: '플로우 다시 시작 (R)',
  prStepperAria: '화면 이동',
  prPrevScreen: '이전 화면',
  prNextScreen: '다음 화면',
  prScaleMode: '크기 모드',
  prStageBg: '스테이지 배경',
  prStageBgTitle: '스테이지 배경 전환 (어둡게 / 슬레이트 / 밝게)',
  prFullscreen: '전체화면 전환',
  prClose: '미리보기 닫기',
  prCloseTitle: '닫기 (Esc)',
  prEmptyHint: '미리볼 아트보드나 프레임이 없습니다.',
  prVScroll: '세로 스크롤',
  prHScroll: '가로 스크롤',

  geModeAria: '그래프 편집기 모드',
  geQuickEasing: '빠른 이징',
  geEasyEaseTitle: 'Easy Ease (F9) — 부드러운 가감속',
  geEaseInTitle: 'Ease In (Shift+F9) — 느린 시작, 빠른 끝',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — 빠른 시작, 부드러운 멈춤',
  geSearchAria: '그래프 채널 검색',
  geSearchPlaceholder: '곡선 필터...',
  geNormalizeTitle: '쉽게 비교할 수 있도록 모든 곡선을 0-100%로 정규화',
  geSelectedOnlyTitle: '선택한 곡선 채널만 표시',
  geToggleInspectorTitle: '이징 및 스프링 곡선 검사기 전환',
  geChannelsAria: '애니메이션 곡선 채널',
  geNoMatchingCurves: '일치하는 곡선 없음',
  geShowLayerCurves: '레이어 곡선 표시',
  geHideLayerCurves: '레이어 곡선 숨기기',
  geCurveSolver: '곡선 솔버',
  geBezierCurves: '베지어 이징 곡선',
  geSpringPresets: '스프링 프리셋',
  geStiffness: '강성',
  geDamping: '감쇠',
  geMass: '질량',

  mtTimelineAria: '키프레임 모션 타임라인',
  mtClipsAria: '애니메이션 클립',
  mtClipName: '클립 이름',
  mtAddClip: '애니메이션 클립 추가',
  mtAddClipTitle: '다른 애니메이션 클립 추가 (Hover, Press, Click, Chain, Auto)',
  mtClipShort: '클립',
  mtClipPresetsAria: '새 클립 프리셋',
  mtActiveTrigger: '활성 클립 트리거',
  mtActiveMode: '활성 클립 재생 모드',
  mtTrackDirAria: '모션 트랙 방향',
  mtRemoveReturn: '사용자 지정 리턴 트랙 제거',
  mtAddReturn: '사용자 지정 리턴 트랙 추가',
  mtFinishEditing: '타임라인 편집 완료',
  mtResetPlayhead: '재생 헤드 초기화',
  mtResetPlayheadTitle: '시작 위치로 이동 (0ms)',
  mtPrevKf: '이전 키프레임',
  mtNextKf: '다음 키프레임',
  mtPlayPreview: '모션 미리보기 재생',
  mtPausePreview: '모션 미리보기 일시정지',
  mtAddKf: '키프레임 추가',
  mtDuplicateKf: '키프레임 복제',
  mtKfName: '키프레임 이름',
  mtKfTime: '키프레임 시간 ms',
  mtKfEasing: '키프레임 이징',
  mtBase: '기본',
  mtDeleteKf: '키프레임 삭제',

  exDialogAria: 'EcoMotion 애니메이션 내보내기',
  exTitle: 'EcoMotion 내보내기',
  exCloseAria: '내보내기 창 닫기',
  exFormatAria: '내보내기 형식',
  exCssHint: 'Cubic-Bezier 곡선과 표시/숨김이 포함된 CSS 키프레임',
  exMotionHint: '스프링과 지연이 포함된 motion/react 컴포넌트',
  exGsapHint: '정확한 오프셋과 이징을 갖춘 GSAP 3 타임라인',
  exLottieHint: 'Lottie v5.7.4 벡터 및 레이어 애니메이션 데이터',
  exWebmHint: 'EcoCore 2D 엔진에서 각 프레임을 브라우저 네이티브 WebM 비디오로 렌더링합니다.',
  exGifHint: '외부 인코더 없이 브라우저에서 직접 반복 GIF89a를 인코딩합니다.',
  exFrameRate: '프레임 속도',
  exDurationLabel: '길이',
  exRendering: '렌더링 중',
  exClose: '닫기',
  exCopy: '복사',
  exCopied: '복사됨',
  exDownload: '다운로드',
  exRenderDownload: '렌더링 및 다운로드',

  pcFillType: '채우기 유형',
  pcSolid: '단색',
  pcGradient: '그라디언트',
  pcFillPreview: '채우기 미리보기',
  pcFillOpacity: '채우기 불투명도',
  pcRemoveFill: '채우기 제거',
  pcGradientType: '그라디언트 유형',
  pcLinear: '선형',
  pcRadial: '방사형',
  pcAddStop: '색상 정지점을 추가하려면 클릭하세요',
  pcRemoveStop: '색상 정지점 제거',
  pcColorPicker: '색상 선택기',

  efEmptyArtboard: 'Design에서 아트보드를 추가해 여기서 미리보세요.',
  efNoArtboard: '아트보드 없음',
  efLaunchPresent: '이 출력 스테이지에서 Present 모드 실행',
  efResetPreview: '실시간 미리보기 초기화',
  efResizeNode: '미리보기 노드 크기 조절',
  efDragResize: '드래그해 미리보기 크기 조절',

  ebUse: '사용',
  ebRemove: '제거',
  ebNewConnection: '새 제공자 연결',
  ebConfigure: '구성',
  ebCancel: '취소',
  ebConnName: '연결 이름',
  ebApiKey: 'API 키',
  ebShow: '표시',
  ebHide: '숨기기',
  ebClear: '지우기',
  ebLocalServerUrl: '로컬 서버 URL',
  ebBaseUrl: '기본 URL',
  ebDefaultModelId: '기본 모델 ID',
  ebTestConn: '연결 테스트',
  ebTesting: '테스트 중…',
  ebTestingConn: '연결 테스트 중…',
  ebSaveConnect: '저장 및 연결',
  ebKeySaved: '키 저장됨',
  ebServerReady: '서버 기본 키 준비됨',
  ebNeedsKey: 'API 키 필요',
  ebDefaultReady: '기본 준비됨',
  ebSuggestedModels: '추천 모델',
  ebEdit: '편집',
  ebCopy: '복사',
  ebCopied: '복사됨',
  ebContinue: '계속',
  ebRetry: '다시 시도',
  ebRetryContinue: '다시 시도 및 계속',
  ebConversations: '대화',
  ebCurrent: '현재',
  ebSendMsg: '메시지 보내기',
  ebManageProviders: '제공자 및 API 키 관리…',
  ebDismissPreview: '미리보기 닫기',
  ebNoMatchingChats: '검색과 일치하는 대화가 없습니다.',
  ebEmptyChatsHint: '대화는 여기에 자동 저장되어 언제든 다시 돌아올 수 있습니다.',
  ebSelectModel: 'AI 모델 선택',
};

const RU: PanelsCopy = {
  ppTrigger: 'Триггер',
  ppAction: 'Действие',
  ppDelay: 'Задержка',
  ppKey: 'Клавиша',
  ppDragDir: 'Направление перетаскивания',
  ppThreshold: 'Порог',
  ppScrollY: 'Прокрутка Y',
  ppWhen: 'Когда',
  ppPreserveScroll: 'Сохранять позицию прокрутки',
  ppOpenEcoFlow: 'Открыть в EcoFlow',
  ppTargetLayer: 'Целевой слой',
  ppChooseLayer: 'Выберите слой',
  ppVariable: 'Переменная',
  ppChooseVariable: 'Выберите переменную',
  ppOperation: 'Операция',
  ppValue: 'Значение',
  ppTrue: 'Истина',
  ppFalse: 'Ложь',
  ppIfVariable: 'Если переменная',
  ppCompare: 'Сравнение',
  ppDoNothing: 'Ничего не делать',
  ppTarget: 'Цель',
  ppNone: 'Нет',
  ppPosition: 'Позиция',
  ppBackdrop: 'Фон',
  ppBlur: 'Размытие',
  ppOffsetX: 'Смещение X',
  ppOffsetY: 'Смещение Y',
  ppCloseOutside: 'Закрывать по клику снаружи',
  ppAnimation: 'Анимация',
  ppDirection: 'Направление',
  ppCurve: 'Кривая',
  ppDuration: 'Длительность',
  ppInteractions: 'Взаимодействия',
  ppAddInteraction: 'Добавить взаимодействие',
  ppRemoveInteraction: 'Удалить взаимодействие',
  ppFlowStart: 'Начало потока',
  ppAddFlowStart: 'Добавить начало потока',
  ppRemoveFlowStart: 'Удалить начало потока',
  ppFlowEmptyHint: 'Нажмите +, чтобы начать поток презентации с этого артборда.',
  ppFlowName: 'Имя потока',
  ppScrollBehavior: 'Поведение прокрутки',
  ppFoldHeight: 'Высота области (Fold)',
  ppStickyOffset: 'Отступ сверху',
  ppOverflow: 'Переполнение',
  ppProtoSettings: 'Настройки прототипа',
  ppDevice: 'Устройство',
  ppWidth: 'Ширина',
  ppHeight: 'Высота',
  ppPresentProto: 'Показать прототип',
  ppRemoveFlow: 'Удалить поток',
  ppAuto: 'Авто',
  ppFlows: 'Сценарии',
  ppEmptySelectLayer: 'Выберите слой, чтобы добавить анимацию или переходы.',
  ppEmptyAddArtboard: 'Добавьте артборд для создания интерактивных прототипов.',

  prPlayerAria: 'Плеер прототипа',
  prActiveFlow: 'Активный поток',
  prBack: 'Назад',
  prBackTitle: 'Назад (Backspace)',
  prResumeAnim: 'Продолжить анимацию',
  prPauseAnim: 'Пауза анимации',
  prRestart: 'Сначала',
  prRestartTitle: 'Перезапустить поток (R)',
  prStepperAria: 'Переключение экранов',
  prPrevScreen: 'Предыдущий экран',
  prNextScreen: 'Следующий экран',
  prScaleMode: 'Режим масштаба',
  prStageBg: 'Фон сцены',
  prStageBgTitle: 'Сменить фон сцены (Тёмный / Серый / Светлый)',
  prFullscreen: 'Полный экран',
  prClose: 'Закрыть просмотр',
  prCloseTitle: 'Закрыть (Esc)',
  prEmptyHint: 'Нет артборда или фрейма для показа.',
  prVScroll: 'Вертикальная прокрутка',
  prHScroll: 'Горизонтальная прокрутка',

  geModeAria: 'Режим редактора графиков',
  geQuickEasing: 'Быстрый easing',
  geEasyEaseTitle: 'Easy Ease (F9) — плавный разгон и замедление',
  geEaseInTitle: 'Ease In (Shift+F9) — медленный старт, быстрый финиш',
  geEaseOutTitle: 'Ease Out (Ctrl+Shift+F9) — быстрый старт, плавная остановка',
  geSearchAria: 'Поиск каналов графика',
  geSearchPlaceholder: 'Фильтр кривых...',
  geNormalizeTitle: 'Нормализовать все кривые в 0–100% для удобного сравнения',
  geSelectedOnlyTitle: 'Показывать только выбранные каналы',
  geToggleInspectorTitle: 'Показать или скрыть инспектор кривой и пружины',
  geChannelsAria: 'Анимированные каналы кривых',
  geNoMatchingCurves: 'Подходящих кривых нет',
  geShowLayerCurves: 'Показать кривые слоя',
  geHideLayerCurves: 'Скрыть кривые слоя',
  geCurveSolver: 'Тип кривой',
  geBezierCurves: 'Кривые Безье',
  geSpringPresets: 'Пресеты пружины',
  geStiffness: 'Жёсткость',
  geDamping: 'Затухание',
  geMass: 'Масса',

  mtTimelineAria: 'Таймлайн ключевых кадров',
  mtClipsAria: 'Клипы анимации',
  mtClipName: 'Имя клипа',
  mtAddClip: 'Добавить клип',
  mtAddClipTitle: 'Добавить ещё один клип (Hover, Press, Click, Chain, Auto)',
  mtClipShort: 'Клип',
  mtClipPresetsAria: 'Пресеты нового клипа',
  mtActiveTrigger: 'Триггер активного клипа',
  mtActiveMode: 'Режим воспроизведения клипа',
  mtTrackDirAria: 'Направление дорожки',
  mtRemoveReturn: 'Удалить обратную дорожку',
  mtAddReturn: 'Добавить обратную дорожку',
  mtFinishEditing: 'Завершить редактирование',
  mtResetPlayhead: 'В начало',
  mtResetPlayheadTitle: 'Перейти в начало (0ms)',
  mtPrevKf: 'Предыдущий кадр',
  mtNextKf: 'Следующий кадр',
  mtPlayPreview: 'Воспроизвести предпросмотр',
  mtPausePreview: 'Пауза предпросмотра',
  mtAddKf: 'Добавить ключевой кадр',
  mtDuplicateKf: 'Дублировать ключевой кадр',
  mtKfName: 'Имя кадра',
  mtKfTime: 'Время кадра (ms)',
  mtKfEasing: 'Easing кадра',
  mtBase: 'База',
  mtDeleteKf: 'Удалить ключевой кадр',

  exDialogAria: 'Экспорт анимации EcoMotion',
  exTitle: 'Экспорт EcoMotion',
  exCloseAria: 'Закрыть окно экспорта',
  exFormatAria: 'Формат экспорта',
  exCssHint: 'Готовые CSS keyframes с кривыми Cubic-Bezier и видимостью In/Out',
  exMotionHint: 'Готовый React-компонент на motion/react с пружинами и задержками',
  exGsapHint: 'Мастер-таймлайн GSAP 3 с точными смещениями и autoAlpha',
  exLottieHint: 'Данные векторной и слоевой анимации Lottie v5.7.4',
  exWebmHint: 'Рендерит каждый кадр напрямую из движка EcoCore в видео WebM.',
  exGifHint: 'Кодирует зацикленный GIF89a прямо в браузере без внешних утилит.',
  exFrameRate: 'Частота кадров',
  exDurationLabel: 'Длительность',
  exRendering: 'Рендеринг',
  exClose: 'Закрыть',
  exCopy: 'Копировать',
  exCopied: 'Скопировано',
  exDownload: 'Скачать',
  exRenderDownload: 'Рендер и скачать',

  pcFillType: 'Тип заливки',
  pcSolid: 'Сплошная',
  pcGradient: 'Градиент',
  pcFillPreview: 'Предпросмотр заливки',
  pcFillOpacity: 'Непрозрачность заливки',
  pcRemoveFill: 'Удалить заливку',
  pcGradientType: 'Тип градиента',
  pcLinear: 'Линейный',
  pcRadial: 'Радиальный',
  pcAddStop: 'Нажмите, чтобы добавить цвет',
  pcRemoveStop: 'Удалить точку цвета',
  pcColorPicker: 'Выбор цвета',

  efEmptyArtboard: 'Добавьте артборд в Design для предпросмотра.',
  efNoArtboard: 'Нет артборда',
  efLaunchPresent: 'Запустить Present с этой сцены вывода',
  efResetPreview: 'Сбросить предпросмотр',
  efResizeNode: 'Изменить размер предпросмотра',
  efDragResize: 'Перетащите для изменения размера',

  ebUse: 'Выбрать',
  ebRemove: 'Удалить',
  ebNewConnection: 'Новое подключение',
  ebConfigure: 'Настроить',
  ebCancel: 'Отмена',
  ebConnName: 'Имя подключения',
  ebApiKey: 'API-ключ',
  ebShow: 'Показать',
  ebHide: 'Скрыть',
  ebClear: 'Очистить',
  ebLocalServerUrl: 'URL локального сервера',
  ebBaseUrl: 'Базовый URL',
  ebDefaultModelId: 'ID модели по умолчанию',
  ebTestConn: 'Проверить',
  ebTesting: 'Проверка…',
  ebTestingConn: 'Проверка подключения…',
  ebSaveConnect: 'Сохранить и подключить',
  ebKeySaved: 'Ключ сохранён',
  ebServerReady: 'Ключ сервера готов',
  ebNeedsKey: 'Нужен API-ключ',
  ebDefaultReady: 'По умолчанию готов',
  ebSuggestedModels: 'Рекомендуемые модели',
  ebEdit: 'Изменить',
  ebCopy: 'Копировать',
  ebCopied: 'Скопировано',
  ebContinue: 'Продолжить',
  ebRetry: 'Повторить',
  ebRetryContinue: 'Повторить и продолжить',
  ebConversations: 'Диалоги',
  ebCurrent: 'Текущий',
  ebSendMsg: 'Отправить',
  ebManageProviders: 'Управление провайдерами и API-ключами…',
  ebDismissPreview: 'Скрыть превью',
  ebNoMatchingChats: 'Нет диалогов по вашему запросу.',
  ebEmptyChatsHint: 'Ваши диалоги сохраняются автоматически — можно вернуться в любой момент.',
  ebSelectModel: 'Выбор AI-модели',
};

export const PANELS_COPY: Readonly<Record<AppLanguage, PanelsCopy>> = {
  en: EN,
  fa: FA,
  ar: AR,
  zh: ZH,
  ko: KO,
  ru: RU,
};

export function getPanelsCopy(language: AppLanguage): PanelsCopy {
  return PANELS_COPY[language] ?? PANELS_COPY.en;
}

export function usePanelsI18n(): {
  readonly language: AppLanguage;
  readonly isRtl: boolean;
  readonly dir: 'rtl' | 'ltr';
  readonly p: PanelsCopy;
} {
  const [prefs] = useStudioPreferences();
  const language = prefs.language;
  const isRtl = isRtlLanguage(language);
  return {
    language,
    isRtl,
    dir: isRtl ? 'rtl' : 'ltr',
    p: getPanelsCopy(language),
  };
}
