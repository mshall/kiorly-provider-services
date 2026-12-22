export type Lang = 'ar' | 'en' | 'fr' | 'es';
type Dict = Record<string, string>;

/**
 * Widget copy status. Arabic and English are the approved sources. French and Spanish below are MACHINE_DRAFT (P3 row 2, 2026-12-22):
 * not native-reviewed, never offered while platform.i18n_fr / platform.i18n_es are OFF (the embed server resolves the locale against
 * the launch-locked flags; with the gate OFF fr/es fall back to en/ar). Held wording (consent, financial, legal, opt-in) is NOT
 * translated: those keys are listed in HELD_WIDGET_KEYS and t() falls back to English for them.
 */
export const WIDGET_COPY_REVIEW: Record<Lang, 'SOURCE_APPROVED' | 'MACHINE_DRAFT'> = { ar: 'SOURCE_APPROVED', en: 'SOURCE_APPROVED', fr: 'MACHINE_DRAFT', es: 'MACHINE_DRAFT' };
/** Held list: legal/consent/financial wording stays approved English (and Arabic) until a native reviewer signs a translation. */
export const HELD_WIDGET_KEYS = ['consent', 'consentDraft', 'reminders', 'analytics', 'deposit', 'depositNote'] as const;
/** Deliberately identical in every language (ISO currency code). */
export const WIDGET_DO_NOT_TRANSLATE = ['currency'] as const;

/** Widget strings (AR/EN approved source + FR/ES MACHINE_DRAFT). Consent wording is a draft until counsel signs it (NEEDS_HUMAN, same status as the patient app). */
const en: Dict = {
  title: 'Book an appointment', loading: 'Loading availability', retry: 'Try again', back: 'Back', next: 'Continue',
  steps: 'Booking steps', step1: 'Doctor and visit', step2: 'Time', step3: 'Confirm', step4: 'Done',
  chooseDoctor: 'Choose a doctor', chooseVisit: 'Choose a visit type', chooseSpecialty: 'Specialty', allSpecialties: 'All specialties',
  fee: 'Fee', reviews: 'reviews', noDoctors: 'No doctors are available for online booking here yet.', noDoctorsHelp: 'Please contact the clinic directly.',
  chooseDay: 'Choose a day', chooseTime: 'Choose a time', noSlots: 'No free times in the next two weeks.', moreDates: 'Look further ahead', slotsFailed: 'Could not load times.',
  free: 'free times', signInTitle: 'Confirm with your phone', signInBody: 'Sign in with your phone number to confirm. We send a one-time code; no password needed.', signIn: 'Continue with phone number',
  signingIn: 'Waiting for sign-in', signInCancelled: 'Sign-in was closed. You can try again.', signInBlocked: 'The sign-in window was blocked. Allow pop-ups for this page and try again.', signedIn: 'Signed in',
  holding: 'We are holding this time for you', timeLeft: 'Time left', expired: 'The hold expired. Please choose a time again.', summary: 'Your visit', when: 'When', who: 'Doctor', visit: 'Visit',
  consent: 'I agree that Kiorly shares my name and phone number with the clinic to make this booking.', consentDraft: 'Draft wording, pending legal review.', reminders: 'Send me appointment reminders (optional)',
  analytics: 'Help improve online booking with anonymous statistics (optional)', confirm: 'Confirm booking', confirming: 'Confirming',
  slotTaken: 'Someone just took that time.', pickAnother: 'Pick another time', alternatives: 'Nearby times',
  doneTitle: 'Your booking is in', doneConfirmed: 'Confirmed', donePending: 'Waiting for the clinic to confirm', doneText: 'You will get updates by SMS or in the Kiorly app.',
  openApp: 'Open in the Kiorly app', openAppHint: 'No app yet? The link takes you to the store.', deposit: 'Pay the deposit', depositNote: 'A deposit is needed to keep this time.', bookAnother: 'Book another time',
  offline: 'You are offline. Reconnect to continue.', errTitle: 'Something went wrong', errGeneric: 'We could not complete that. Please try again.', errRate: 'Too many attempts. Please wait a minute.',
  errOrigin: 'This website is not allowed to show the booking form.', errFlag: 'Online booking is paused right now.', errNotFound: 'This booking form could not be found.', errSession: 'Your session expired. Reload the page.',
  errHold: 'You already hold the maximum number of times. Finish or release one first.', errUnavailable: 'The clinic system is busy. Try again in a moment.', brandLine: 'Booking by Kiorly', logoAlt: 'Clinic logo',
  currency: 'EGP', required: 'Please accept to continue.', nameLabel: 'Your full name', nameHelp: 'As it should appear on your booking. Your phone number comes from your sign-in.', saveContinue: 'Save and continue', nameRequired: 'Please enter your name.',
};
const ar: Dict = {
  title: 'احجز موعدك', loading: 'جارٍ تحميل المواعيد', retry: 'حاول مرة أخرى', back: 'رجوع', next: 'متابعة',
  steps: 'خطوات الحجز', step1: 'الطبيب والزيارة', step2: 'الموعد', step3: 'التأكيد', step4: 'تم',
  chooseDoctor: 'اختر الطبيب', chooseVisit: 'اختر نوع الزيارة', chooseSpecialty: 'التخصص', allSpecialties: 'كل التخصصات',
  fee: 'الرسوم', reviews: 'تقييم', noDoctors: 'لا يوجد أطباء متاحون للحجز الإلكتروني هنا حتى الآن.', noDoctorsHelp: 'من فضلك تواصل مع العيادة مباشرة.',
  chooseDay: 'اختر اليوم', chooseTime: 'اختر الوقت', noSlots: 'لا توجد مواعيد متاحة خلال الأسبوعين القادمين.', moreDates: 'عرض مواعيد أبعد', slotsFailed: 'تعذر تحميل المواعيد.',
  free: 'موعد متاح', signInTitle: 'أكّد برقم هاتفك', signInBody: 'سجّل الدخول برقم هاتفك للتأكيد. سنرسل رمزًا لمرة واحدة بدون كلمة مرور.', signIn: 'المتابعة برقم الهاتف',
  signingIn: 'في انتظار تسجيل الدخول', signInCancelled: 'تم إغلاق نافذة تسجيل الدخول. يمكنك المحاولة مرة أخرى.', signInBlocked: 'تم حظر نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة لهذه الصفحة وحاول مرة أخرى.', signedIn: 'تم تسجيل الدخول',
  holding: 'نحجز هذا الموعد لك', timeLeft: 'الوقت المتبقي', expired: 'انتهت مدة الحجز المؤقت. اختر موعدًا مرة أخرى.', summary: 'زيارتك', when: 'الموعد', who: 'الطبيب', visit: 'الزيارة',
  consent: 'أوافق على أن تشارك كيورلي اسمي ورقم هاتفي مع العيادة لإتمام هذا الحجز.', consentDraft: 'صيغة مبدئية بانتظار المراجعة القانونية.', reminders: 'أرسلوا لي تذكيرات بالموعد (اختياري)',
  analytics: 'ساعد في تحسين الحجز الإلكتروني بإحصاءات مجهولة (اختياري)', confirm: 'تأكيد الحجز', confirming: 'جارٍ التأكيد',
  slotTaken: 'حجز شخص آخر هذا الموعد للتو.', pickAnother: 'اختر موعدًا آخر', alternatives: 'مواعيد قريبة',
  doneTitle: 'تم استلام حجزك', doneConfirmed: 'مؤكد', donePending: 'في انتظار تأكيد العيادة', doneText: 'ستصلك التحديثات برسالة نصية أو داخل تطبيق كيورلي.',
  openApp: 'افتح في تطبيق كيورلي', openAppHint: 'ليس لديك التطبيق؟ سيأخذك الرابط إلى المتجر.', deposit: 'ادفع العربون', depositNote: 'يلزم دفع عربون للاحتفاظ بهذا الموعد.', bookAnother: 'احجز موعدًا آخر',
  offline: 'أنت غير متصل. أعد الاتصال للمتابعة.', errTitle: 'حدث خطأ', errGeneric: 'تعذر إتمام ذلك. حاول مرة أخرى.', errRate: 'محاولات كثيرة. انتظر دقيقة.',
  errOrigin: 'هذا الموقع غير مسموح له بعرض نموذج الحجز.', errFlag: 'الحجز الإلكتروني متوقف مؤقتًا.', errNotFound: 'لم نعثر على نموذج الحجز هذا.', errSession: 'انتهت الجلسة. أعد تحميل الصفحة.',
  errHold: 'لديك بالفعل الحد الأقصى من المواعيد المحجوزة. أنهِ أحدها أو أفرج عنه أولًا.', errUnavailable: 'نظام العيادة مشغول. حاول بعد قليل.', brandLine: 'الحجز عبر كيورلي', logoAlt: 'شعار العيادة',
  currency: 'ج.م', required: 'من فضلك وافق للمتابعة.', nameLabel: 'اسمك الكامل', nameHelp: 'كما سيظهر في حجزك. رقم هاتفك يأتي من تسجيل الدخول.', saveContinue: 'حفظ ومتابعة', nameRequired: 'من فضلك أدخل اسمك.',
};

/** French — MACHINE_DRAFT. Held keys (HELD_WIDGET_KEYS) are intentionally absent and fall back to English. */
const fr: Dict = {
  title: "Prendre rendez-vous", loading: "Chargement des disponibilités", retry: "Réessayer", back: "Retour", next: "Continuer",
  steps: "Étapes de la réservation", step1: "Médecin et consultation", step2: "Horaire", step3: "Confirmation", step4: "Terminé",
  chooseDoctor: "Choisissez un médecin", chooseVisit: "Choisissez un type de consultation", chooseSpecialty: "Spécialité", allSpecialties: "Toutes les spécialités",
  fee: "Tarif", reviews: "avis", noDoctors: "Aucun médecin n'est encore disponible pour la réservation en ligne ici.", noDoctorsHelp: "Veuillez contacter directement la clinique.",
  chooseDay: "Choisissez un jour", chooseTime: "Choisissez une heure", noSlots: "Aucun créneau disponible dans les deux prochaines semaines.", moreDates: "Voir plus loin", slotsFailed: "Impossible de charger les horaires.",
  free: "créneaux disponibles", signInTitle: "Confirmez avec votre téléphone", signInBody: "Connectez-vous avec votre numéro de téléphone pour confirmer. Nous vous envoyons un code à usage unique ; aucun mot de passe n'est nécessaire.", signIn: "Continuer avec le numéro de téléphone",
  signingIn: "En attente de connexion", signInCancelled: "La connexion a été fermée. Vous pouvez réessayer.", signInBlocked: "La fenêtre de connexion a été bloquée. Autorisez les fenêtres pop-up pour cette page et réessayez.", signedIn: "Connecté",
  holding: "Nous vous réservons ce créneau", timeLeft: "Temps restant", expired: "La réservation temporaire a expiré. Veuillez choisir une nouvelle heure.", summary: "Votre consultation", when: "Quand", who: "Médecin", visit: "Consultation",
  confirm: "Confirmer la réservation", confirming: "Confirmation en cours",
  slotTaken: "Quelqu'un vient de réserver ce créneau.", pickAnother: "Choisir une autre heure", alternatives: "Créneaux à proximité",
  doneTitle: "Votre réservation est enregistrée", doneConfirmed: "Confirmée", donePending: "En attente de la confirmation de la clinique", doneText: "Vous recevrez des mises à jour par SMS ou dans l'application Kiorly.",
  openApp: "Ouvrir dans l'application Kiorly", openAppHint: "Pas encore d'application ? Le lien vous mène à la boutique.", bookAnother: "Réserver un autre créneau",
  offline: "Vous êtes hors ligne. Reconnectez-vous pour continuer.", errTitle: "Une erreur s'est produite", errGeneric: "Nous n'avons pas pu terminer cette action. Veuillez réessayer.", errRate: "Trop de tentatives. Veuillez patienter une minute.",
  errOrigin: "Ce site n'est pas autorisé à afficher le formulaire de réservation.", errFlag: "La réservation en ligne est momentanément suspendue.", errNotFound: "Ce formulaire de réservation est introuvable.", errSession: "Votre session a expiré. Rechargez la page.",
  errHold: "Vous avez déjà atteint le nombre maximal de créneaux réservés. Terminez ou libérez-en un d'abord.", errUnavailable: "Le système de la clinique est occupé. Réessayez dans un instant.", brandLine: "Réservation par Kiorly", logoAlt: "Logo de la clinique",
  currency: "EGP", required: "Veuillez accepter pour continuer.", nameLabel: "Votre nom complet", nameHelp: "Tel qu'il doit apparaître sur votre réservation. Votre numéro de téléphone provient de votre connexion.", saveContinue: "Enregistrer et continuer", nameRequired: "Veuillez saisir votre nom.",
};

/** Spanish — MACHINE_DRAFT. Held keys (HELD_WIDGET_KEYS) are intentionally absent and fall back to English. */
const es: Dict = {
  title: "Reservar una cita", loading: "Cargando disponibilidad", retry: "Intentar de nuevo", back: "Atrás", next: "Continuar",
  steps: "Pasos de la reserva", step1: "Médico y consulta", step2: "Hora", step3: "Confirmación", step4: "Listo",
  chooseDoctor: "Elija un médico", chooseVisit: "Elija un tipo de consulta", chooseSpecialty: "Especialidad", allSpecialties: "Todas las especialidades",
  fee: "Tarifa", reviews: "reseñas", noDoctors: "Aún no hay médicos disponibles para reservar en línea aquí.", noDoctorsHelp: "Póngase en contacto directamente con la clínica.",
  chooseDay: "Elija un día", chooseTime: "Elija una hora", noSlots: "No hay horas disponibles en las próximas dos semanas.", moreDates: "Ver más adelante", slotsFailed: "No se pudieron cargar los horarios.",
  free: "horas disponibles", signInTitle: "Confirme con su teléfono", signInBody: "Inicie sesión con su número de teléfono para confirmar. Le enviamos un código de un solo uso; no se necesita contraseña.", signIn: "Continuar con el número de teléfono",
  signingIn: "Esperando el inicio de sesión", signInCancelled: "Se cerró el inicio de sesión. Puede intentarlo de nuevo.", signInBlocked: "Se bloqueó la ventana de inicio de sesión. Permita las ventanas emergentes para esta página e inténtelo de nuevo.", signedIn: "Sesión iniciada",
  holding: "Le estamos guardando esta hora", timeLeft: "Tiempo restante", expired: "La reserva temporal ha caducado. Elija una hora de nuevo.", summary: "Su consulta", when: "Cuándo", who: "Médico", visit: "Consulta",
  confirm: "Confirmar la reserva", confirming: "Confirmando",
  slotTaken: "Alguien acaba de reservar esa hora.", pickAnother: "Elegir otra hora", alternatives: "Horas cercanas",
  doneTitle: "Su reserva está registrada", doneConfirmed: "Confirmada", donePending: "Pendiente de confirmación por la clínica", doneText: "Recibirá actualizaciones por SMS o en la aplicación Kiorly.",
  openApp: "Abrir en la aplicación Kiorly", openAppHint: "¿Aún no tiene la aplicación? El enlace le lleva a la tienda.", bookAnother: "Reservar otra hora",
  offline: "Está sin conexión. Vuelva a conectarse para continuar.", errTitle: "Algo ha salido mal", errGeneric: "No pudimos completar esa acción. Inténtelo de nuevo.", errRate: "Demasiados intentos. Espere un minuto.",
  errOrigin: "Este sitio web no está autorizado a mostrar el formulario de reserva.", errFlag: "La reserva en línea está suspendida en este momento.", errNotFound: "No se encontró este formulario de reserva.", errSession: "Su sesión ha caducado. Recargue la página.",
  errHold: "Ya tiene el número máximo de horas reservadas. Complete o libere una primero.", errUnavailable: "El sistema de la clínica está ocupado. Inténtelo de nuevo en un momento.", brandLine: "Reserva con Kiorly", logoAlt: "Logotipo de la clínica",
  currency: "EGP", required: "Acepte para continuar.", nameLabel: "Su nombre completo", nameHelp: "Tal como debe aparecer en su reserva. Su número de teléfono proviene de su inicio de sesión.", saveContinue: "Guardar y continuar", nameRequired: "Introduzca su nombre.",
};

export const STRINGS: Record<Lang, Dict> = { en, ar, fr, es };
export const t = (lang: Lang, key: string): string => STRINGS[lang][key] ?? STRINGS.en[key] ?? key;
