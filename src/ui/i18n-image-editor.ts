import { useMemo } from 'react';
import { isRtlLanguage, useStudioPreferences, type AppLanguage } from './studio-preferences';
import type { CropAspectId, ImageFilterId } from '../engine/image/image-editor';

export interface ImageEditorCopy {
  readonly menuEditImage: string;
  readonly title: string;
  readonly subtitle: string;
  readonly tabAdjust: string;
  readonly tabFilters: string;
  readonly tabCrop: string;
  readonly compareBtn: string;
  readonly comparingBadge: string;
  readonly undoBtn: string;
  readonly redoBtn: string;
  readonly resetAllBtn: string;
  readonly resetSectionBtn: string;
  readonly exportPngBtn: string;
  readonly cancelBtn: string;
  readonly applyBtn: string;
  readonly applyingBtn: string;
  readonly formatLabel: string;
  readonly zoomFit: string;
  readonly zoom100: string;
  readonly filterIntensity: string;
  readonly transformTitle: string;
  readonly rotateLeft: string;
  readonly rotateRight: string;
  readonly flipH: string;
  readonly flipV: string;
  readonly straighten: string;
  readonly aspectRatioTitle: string;
  readonly cropHint: string;
  readonly resetCrop: string;
  readonly cutToolTitle: string;
  readonly cutToolToggle: string;
  readonly cutToolActive: string;
  readonly cutToolHint: string;
  readonly cutoutsCount: (n: number) => string;
  readonly undoCutout: string;
  readonly clearCutouts: string;
  readonly loadingImage: string;
  readonly loadError: string;
  readonly appliedNotice: string;
  readonly exportedNotice: string;
  readonly sliderHint: string;
  readonly groupLight: string;
  readonly groupColor: string;
  readonly groupDetail: string;
  readonly labels: {
    readonly exposure: string;
    readonly brightness: string;
    readonly contrast: string;
    readonly highlights: string;
    readonly shadows: string;
    readonly saturation: string;
    readonly vibrance: string;
    readonly temperature: string;
    readonly tint: string;
    readonly sharpness: string;
    readonly blur: string;
    readonly vignette: string;
    readonly fade: string;
  };
  readonly filters: Readonly<Record<ImageFilterId, string>>;
  readonly aspects: Readonly<Record<CropAspectId, string>>;
}

const EN: ImageEditorCopy = {
  menuEditImage: 'Edit Image…',
  title: 'Edit Image',
  subtitle: 'Non-destructive preview · Full-res export on Apply',
  tabAdjust: 'Adjust',
  tabFilters: 'Filters',
  tabCrop: 'Crop & Cut',
  compareBtn: 'Compare',
  comparingBadge: 'Original',
  undoBtn: 'Undo',
  redoBtn: 'Redo',
  resetAllBtn: 'Reset',
  resetSectionBtn: 'Reset',
  exportPngBtn: 'Export PNG',
  cancelBtn: 'Cancel',
  applyBtn: 'Apply',
  applyingBtn: 'Rendering…',
  formatLabel: 'Format',
  zoomFit: 'Fit',
  zoom100: '100%',
  filterIntensity: 'Intensity',
  transformTitle: 'Transform',
  rotateLeft: 'Rotate Left',
  rotateRight: 'Rotate Right',
  flipH: 'Flip H',
  flipV: 'Flip V',
  straighten: 'Straighten',
  aspectRatioTitle: 'Aspect ratio',
  cropHint: 'Drag edges or corners on the image to crop.',
  resetCrop: 'Reset crop',
  cutToolTitle: 'Cutout tool (Transparent)',
  cutToolToggle: 'Enable Cut tool',
  cutToolActive: 'Cut mode active',
  cutToolHint: 'Drag a rectangle over the image to erase it to transparency.',
  cutoutsCount: (n) => (n === 1 ? '1 cutout region' : `${n} cutout regions`),
  undoCutout: 'Undo last cut',
  clearCutouts: 'Clear cuts',
  loadingImage: 'Loading image…',
  loadError: 'Could not decode this image.',
  appliedNotice: 'Image updated',
  exportedNotice: 'PNG exported',
  sliderHint: 'Double-click any label to reset',
  groupLight: 'Light & Tone',
  groupColor: 'Color',
  groupDetail: 'Detail & Style',
  labels: {
    exposure: 'Exposure',
    brightness: 'Brightness',
    contrast: 'Contrast',
    highlights: 'Highlights',
    shadows: 'Shadows',
    saturation: 'Saturation',
    vibrance: 'Vibrance',
    temperature: 'Temperature',
    tint: 'Tint',
    sharpness: 'Sharpness',
    blur: 'Blur',
    vignette: 'Vignette',
    fade: 'Fade',
  },
  filters: {
    none: 'Original',
    vivid: 'Vivid',
    warm: 'Warm',
    cool: 'Cool',
    bw: 'B&W',
    noir: 'Noir',
    sepia: 'Sepia',
    cinematic: 'Cinematic',
    dramatic: 'Dramatic',
    matte: 'Matte',
    pastel: 'Pastel',
    vintage: 'Vintage',
  },
  aspects: {
    free: 'Free',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

const FA: ImageEditorCopy = {
  menuEditImage: 'ویرایش تصویر…',
  title: 'ویرایش تصویر',
  subtitle: 'پیش‌نمایش سبک و سریع · خروجی با کیفیت اصلی هنگام اعمال',
  tabAdjust: 'تنظیمات',
  tabFilters: 'فیلترها',
  tabCrop: 'برش و کات',
  compareBtn: 'مقایسه',
  comparingBadge: 'نسخه‌ی اصلی',
  undoBtn: 'واگرد',
  redoBtn: 'ازنو',
  resetAllBtn: 'بازنشانی همه',
  resetSectionBtn: 'بازنشانی',
  exportPngBtn: 'خروجی PNG',
  cancelBtn: 'انصراف',
  applyBtn: 'اعمال تغییرات',
  applyingBtn: 'در حال پردازش…',
  formatLabel: 'فرمت',
  zoomFit: 'هم‌اندازه',
  zoom100: '۱۰۰٪',
  filterIntensity: 'شدت فیلتر',
  transformTitle: 'تبدیل',
  rotateLeft: 'چرخش به چپ',
  rotateRight: 'چرخش به راست',
  flipH: 'آینه افقی',
  flipV: 'آینه عمودی',
  straighten: 'تراز کردن زاویه',
  aspectRatioTitle: 'نسبت تصویر',
  cropHint: 'لبه‌ها یا گوشه‌های کادر روی تصویر را بکشید تا برش داده شود.',
  resetCrop: 'حذف برش',
  cutToolTitle: 'ابزار کات (شفاف)',
  cutToolToggle: 'فعال‌کردن ابزار کات',
  cutToolActive: 'حالت کات فعال است',
  cutToolHint: 'یک مستطیل روی تصویر بکشید تا آن بخش کاملاً شفاف و حذف شود.',
  cutoutsCount: (n) => `${n} بخش کات‌شده`,
  undoCutout: 'حذف آخرین کات',
  clearCutouts: 'پاک‌کردن همه',
  loadingImage: 'در حال بارگذاری تصویر…',
  loadError: 'امکان خواندن این تصویر وجود ندارد.',
  appliedNotice: 'تصویر به‌روزرسانی شد',
  exportedNotice: 'فایل PNG ذخیره شد',
  sliderHint: 'برای صفر کردن هر گزینه روی نام آن دوبار کلیک کنید',
  groupLight: 'نور و کنتراست',
  groupColor: 'رنگ',
  groupDetail: 'جزئیات و افکت',
  labels: {
    exposure: 'نوردهی',
    brightness: 'روشنایی',
    contrast: 'کنتراست',
    highlights: 'نقاط روشن',
    shadows: 'سایه‌ها',
    saturation: 'اشباع رنگ',
    vibrance: 'شادابی رنگ',
    temperature: 'دمای رنگ',
    tint: 'ته‌رنگ',
    sharpness: 'وضوح',
    blur: 'محو شدگی',
    vignette: 'تیرگی حاشیه',
    fade: 'مات شدن',
  },
  filters: {
    none: 'اصلی',
    vivid: 'زنده',
    warm: 'گرم',
    cool: 'سرد',
    bw: 'سیاه‌وسفید',
    noir: 'نوآر',
    sepia: 'سپیا',
    cinematic: 'سینمایی',
    dramatic: 'دراماتیک',
    matte: 'مات',
    pastel: 'پاستلی',
    vintage: 'وینتیج',
  },
  aspects: {
    free: 'آزاد',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

const AR: ImageEditorCopy = {
  menuEditImage: 'تعديل الصورة…',
  title: 'تعديل الصورة',
  subtitle: 'معاينة فورية · تصدير بالدقة الكاملة عند التطبيق',
  tabAdjust: 'الضبط',
  tabFilters: 'الفلاتر',
  tabCrop: 'القص والقطع',
  compareBtn: 'مقارنة',
  comparingBadge: 'الأصلية',
  undoBtn: 'تراجع',
  redoBtn: 'إعادة',
  resetAllBtn: 'إعادة ضبط',
  resetSectionBtn: 'إعادة ضبط',
  exportPngBtn: 'تصدير PNG',
  cancelBtn: 'إلغاء',
  applyBtn: 'تطبيق',
  applyingBtn: 'جارٍ المعالجة…',
  formatLabel: 'الصيغة',
  zoomFit: 'ملاءمة',
  zoom100: '100%',
  filterIntensity: 'الشدة',
  transformTitle: 'تحويل',
  rotateLeft: 'تدوير يساراً',
  rotateRight: 'تدوير يميناً',
  flipH: 'قلب أفقي',
  flipV: 'قلب عمودي',
  straighten: 'استقامة',
  aspectRatioTitle: 'نسبة العرض',
  cropHint: 'اسحب الحواف أو الزوايا على الصورة للقص.',
  resetCrop: 'إعادة القص',
  cutToolTitle: 'أداة القطع (شفاف)',
  cutToolToggle: 'تفعيل أداة القطع',
  cutToolActive: 'وضع القطع نشط',
  cutToolHint: 'اسحب مستطيلاً على الصورة لمحو المنطقة إلى شفافية.',
  cutoutsCount: (n) => `${n} مناطق مقطوعة`,
  undoCutout: 'التراجع عن آخر قطع',
  clearCutouts: 'مسح الكل',
  loadingImage: 'جارٍ تحميل الصورة…',
  loadError: 'تعذر فك ترميز هذه الصورة.',
  appliedNotice: 'تم تحديث الصورة',
  exportedNotice: 'تم تصدير PNG',
  sliderHint: 'انقر نقراً مزدوجاً على التسمية لإعادة الضبط',
  groupLight: 'الإضاءة والتباين',
  groupColor: 'الألوان',
  groupDetail: 'التفاصيل والتأثيرات',
  labels: {
    exposure: 'التعريض',
    brightness: 'السطوع',
    contrast: 'التباين',
    highlights: 'الإضاءات العالية',
    shadows: 'الظلال',
    saturation: 'التشبع',
    vibrance: 'الحيوية',
    temperature: 'الحرارة',
    tint: 'الصبغة',
    sharpness: 'الحدة',
    blur: 'التمويه',
    vignette: 'التعتيم المحيطي',
    fade: 'البهتان',
  },
  filters: {
    none: 'أصلي',
    vivid: 'زاهي',
    warm: 'دافئ',
    cool: 'بارد',
    bw: 'أبيض وأسود',
    noir: 'نوار',
    sepia: 'سيبيا',
    cinematic: 'سينمائي',
    dramatic: 'درامي',
    matte: 'مطفأ',
    pastel: 'باستيل',
    vintage: 'كلاسيكي',
  },
  aspects: {
    free: 'حر',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

const ZH: ImageEditorCopy = {
  menuEditImage: '编辑图像…',
  title: '编辑图像',
  subtitle: '实时轻量预览 · 应用时按原始分辨率导出',
  tabAdjust: '调整',
  tabFilters: '滤镜',
  tabCrop: '裁剪与抠除',
  compareBtn: '对比',
  comparingBadge: '原图',
  undoBtn: '撤销',
  redoBtn: '重做',
  resetAllBtn: '重置全部',
  resetSectionBtn: '重置',
  exportPngBtn: '导出 PNG',
  cancelBtn: '取消',
  applyBtn: '应用',
  applyingBtn: '正在渲染…',
  formatLabel: '格式',
  zoomFit: '适应',
  zoom100: '100%',
  filterIntensity: '强度',
  transformTitle: '变换',
  rotateLeft: '向左旋转',
  rotateRight: '向右旋转',
  flipH: '水平翻转',
  flipV: '垂直翻转',
  straighten: '拉直',
  aspectRatioTitle: '宽高比',
  cropHint: '拖动图像上的边框或角点即可裁剪。',
  resetCrop: '重置裁剪',
  cutToolTitle: '透明抠除工具',
  cutToolToggle: '启用抠除工具',
  cutToolActive: '抠除模式已启用',
  cutToolHint: '在图像上拖拽矩形区域即可将其擦除为透明。',
  cutoutsCount: (n) => `${n} 个抠除区域`,
  undoCutout: '撤销上次抠除',
  clearCutouts: '清空',
  loadingImage: '正在加载图像…',
  loadError: '无法解码此图像。',
  appliedNotice: '图像已更新',
  exportedNotice: '已导出 PNG',
  sliderHint: '双击任意标签可重置数值',
  groupLight: '光影与对比',
  groupColor: '色彩',
  groupDetail: '细节与风格',
  labels: {
    exposure: '曝光',
    brightness: '亮度',
    contrast: '对比度',
    highlights: '高光',
    shadows: '阴影',
    saturation: '饱和度',
    vibrance: '自然饱和度',
    temperature: '色温',
    tint: '色调',
    sharpness: '锐化',
    blur: '模糊',
    vignette: '暗角',
    fade: '褪色',
  },
  filters: {
    none: '原图',
    vivid: '鲜艳',
    warm: '暖色',
    cool: '冷色',
    bw: '黑白',
    noir: '胶片黑',
    sepia: '怀旧棕',
    cinematic: '电影感',
    dramatic: '戏剧',
    matte: '哑光',
    pastel: '柔和',
    vintage: '复古',
  },
  aspects: {
    free: '自由',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

const KO: ImageEditorCopy = {
  menuEditImage: '이미지 편집…',
  title: '이미지 편집',
  subtitle: '실시간 경량 미리보기 · 적용 시 원본 해상도 출력',
  tabAdjust: '조정',
  tabFilters: '필터',
  tabCrop: '자르기 및 컷',
  compareBtn: '비교',
  comparingBadge: '원본',
  undoBtn: '실행 취소',
  redoBtn: '다시 실행',
  resetAllBtn: '모두 초기화',
  resetSectionBtn: '초기화',
  exportPngBtn: 'PNG 내보내기',
  cancelBtn: '취소',
  applyBtn: '적용',
  applyingBtn: '렌더링 중…',
  formatLabel: '형식',
  zoomFit: '맞춤',
  zoom100: '100%',
  filterIntensity: '강도',
  transformTitle: '변형',
  rotateLeft: '왼쪽 회전',
  rotateRight: '오른쪽 회전',
  flipH: '좌우 반전',
  flipV: '상하 반전',
  straighten: '수평 맞추기',
  aspectRatioTitle: '비율',
  cropHint: '이미지의 모서리나 변을 드래그하여 자르세요.',
  resetCrop: '자르기 초기화',
  cutToolTitle: '투명 컷아웃 도구',
  cutToolToggle: '컷 도구 켜기',
  cutToolActive: '컷 모드 활성',
  cutToolHint: '이미지 위에 사각형을 드래그해 투명하게 지웁니다.',
  cutoutsCount: (n) => `${n}개 영역 삭제됨`,
  undoCutout: '마지막 컷 취소',
  clearCutouts: '모두 지우기',
  loadingImage: '이미지 불러오는 중…',
  loadError: '이미지를 디코딩할 수 없습니다.',
  appliedNotice: '이미지가 업데이트됨',
  exportedNotice: 'PNG 내보내기 완료',
  sliderHint: '라벨을 두 번 클릭하면 초기화됩니다',
  groupLight: '빛과 톤',
  groupColor: '색상',
  groupDetail: '디테일 및 스타일',
  labels: {
    exposure: '노출',
    brightness: '밝기',
    contrast: '대비',
    highlights: '하이라이트',
    shadows: '그림자',
    saturation: '채도',
    vibrance: '생동감',
    temperature: '색온도',
    tint: '색조',
    sharpness: '선명도',
    blur: '흐림',
    vignette: '비네트',
    fade: '페이드',
  },
  filters: {
    none: '원본',
    vivid: '선명하게',
    warm: '따뜻함',
    cool: '차가움',
    bw: '흑백',
    noir: '누아르',
    sepia: '세피아',
    cinematic: '시네마틱',
    dramatic: '드라마틱',
    matte: '매트',
    pastel: '파스텔',
    vintage: '빈티지',
  },
  aspects: {
    free: '자유',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

const RU: ImageEditorCopy = {
  menuEditImage: 'Редактировать изображение…',
  title: 'Редактирование изображения',
  subtitle: 'Лёгкое предпросмотр · Экспорт в полном разрешении при применении',
  tabAdjust: 'Коррекция',
  tabFilters: 'Фильтры',
  tabCrop: 'Кадр и вырез',
  compareBtn: 'Сравнить',
  comparingBadge: 'Оригинал',
  undoBtn: 'Отменить',
  redoBtn: 'Повторить',
  resetAllBtn: 'Сбросить всё',
  resetSectionBtn: 'Сбросить',
  exportPngBtn: 'Экспорт PNG',
  cancelBtn: 'Отмена',
  applyBtn: 'Применить',
  applyingBtn: 'Обработка…',
  formatLabel: 'Формат',
  zoomFit: 'Вписать',
  zoom100: '100%',
  filterIntensity: 'Сила',
  transformTitle: 'Преобразование',
  rotateLeft: 'Повернуть влево',
  rotateRight: 'Повернуть вправо',
  flipH: 'Отразить гориз.',
  flipV: 'Отразить верт.',
  straighten: 'Выравнивание',
  aspectRatioTitle: 'Пропорции',
  cropHint: 'Потяните края или углы рамки на изображении для обрезки.',
  resetCrop: 'Сбросить кадр',
  cutToolTitle: 'Инструмент выреза (прозрачность)',
  cutToolToggle: 'Включить вырез',
  cutToolActive: 'Режим выреза активен',
  cutToolHint: 'Выделите прямоугольник на изображении, чтобы сделать его прозрачным.',
  cutoutsCount: (n) => `${n} обл. вырезано`,
  undoCutout: 'Отменить вырез',
  clearCutouts: 'Очистить',
  loadingImage: 'Загрузка изображения…',
  loadError: 'Не удалось декодировать изображение.',
  appliedNotice: 'Изображение обновлено',
  exportedNotice: 'PNG экспортирован',
  sliderHint: 'Дважды нажмите на подпись, чтобы сбросить',
  groupLight: 'Свет и тон',
  groupColor: 'Цвет',
  groupDetail: 'Детали и стиль',
  labels: {
    exposure: 'Экспозиция',
    brightness: 'Яркость',
    contrast: 'Контраст',
    highlights: 'Света',
    shadows: 'Тени',
    saturation: 'Насыщенность',
    vibrance: 'Красочность',
    temperature: 'Температура',
    tint: 'Оттенок',
    sharpness: 'Резкость',
    blur: 'Размытие',
    vignette: 'Виньетка',
    fade: 'Выцветание',
  },
  filters: {
    none: 'Оригинал',
    vivid: 'Сочный',
    warm: 'Тёплый',
    cool: 'Холодный',
    bw: 'Ч/Б',
    noir: 'Нуар',
    sepia: 'Сепия',
    cinematic: 'Кино',
    dramatic: 'Драма',
    matte: 'Матовый',
    pastel: 'Пастель',
    vintage: 'Винтаж',
  },
  aspects: {
    free: 'Свободно',
    '1:1': '1:1',
    '4:3': '4:3',
    '3:2': '3:2',
    '16:9': '16:9',
    '9:16': '9:16',
    '4:5': '4:5',
  },
};

export const IMAGE_EDITOR_COPY: Readonly<Record<AppLanguage, ImageEditorCopy>> = {
  en: EN,
  fa: FA,
  ar: AR,
  zh: ZH,
  ko: KO,
  ru: RU,
};

export function getImageEditorCopy(language: AppLanguage): ImageEditorCopy {
  return IMAGE_EDITOR_COPY[language] ?? EN;
}

export function useImageEditorI18n(): {
  readonly ie: ImageEditorCopy;
  readonly dir: 'ltr' | 'rtl';
  readonly isRtl: boolean;
} {
  const [prefs] = useStudioPreferences();
  const isRtl = isRtlLanguage(prefs.language);
  const ie = useMemo(() => getImageEditorCopy(prefs.language), [prefs.language]);
  return { ie, dir: isRtl ? 'rtl' : 'ltr', isRtl };
}
