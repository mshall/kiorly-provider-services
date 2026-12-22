/**
 * Provider-services fr/es copy catalogue (P3 row 2, 2026-12-22).
 *
 * STATUS: every French and Spanish string below is MACHINE_DRAFT. Nothing here is native-reviewed. The source of truth for
 * English and Arabic stays in the module that already owns it (catalog labels, widget/embed strings, nursing preset, onboarding and
 * provider notifications); this file only carries the candidate fr/es text so a native reviewer can review it in one place.
 *
 * GATES: the language gate is platform.i18n_fr / platform.i18n_es (LAUNCH_LOCKED, OFF everywhere). This file never enables a flag
 * and no runtime path reads it without first checking the provider's own locale support (see provider-locale.ts). With the flags
 * OFF the existing ar/en behaviour is unchanged. Outbound messaging is additionally held by the contract: a MACHINE_DRAFT message
 * is never sent (DomainPolicy: messaging needs HUMAN_REVIEWED), so notification drafts here are review-only.
 *
 * HELD COPY (clinical, consent, financial, legal) is never machine-translated. Those keys are listed in HELD_COPY and have no fr/es
 * text; the existing en/ar source is served instead.
 */

export const PROVIDER_COPY_STATUS = { fr: 'MACHINE_DRAFT', es: 'MACHINE_DRAFT' } as const;
export const PROVIDER_COPY_SOURCE_LOCALE = 'en' as const;
export const PROVIDER_COPY_REVIEW_DATE = '2026-12-22' as const;

export type DraftLocale = 'fr' | 'es';
export interface BilingualDraft { readonly fr: string; readonly es: string }
export type DraftSection = Readonly<Record<string, BilingualDraft>>;

/** Specialties: one fr/es label per platform specialty code (36). Navigation labels only; never clinical advice. */
const SPECIALTIES: DraftSection = {
  dermatology: { fr: 'Dermatologie', es: 'Dermatología' },
  paediatrics: { fr: 'Pédiatrie', es: 'Pediatría' },
  obgyn: { fr: 'Gynécologie-obstétrique', es: 'Ginecología y obstetricia' },
  orthopaedics: { fr: 'Orthopédie', es: 'Ortopedia' },
  ent: { fr: 'ORL', es: 'Otorrinolaringología' },
  internal_medicine: { fr: 'Médecine interne', es: 'Medicina interna' },
  cardiology: { fr: 'Cardiologie', es: 'Cardiología' },
  psychiatry: { fr: 'Psychiatrie', es: 'Psiquiatría' },
  ophthalmology: { fr: 'Ophtalmologie', es: 'Oftalmología' },
  urology: { fr: 'Urologie', es: 'Urología' },
  dentistry: { fr: 'Médecine dentaire', es: 'Odontología' },
  allergy_immunology: { fr: 'Allergologie et immunologie', es: 'Alergología e inmunología' },
  anesthesiology: { fr: 'Anesthésie-réanimation', es: 'Anestesiología' },
  audiology: { fr: 'Audiologie et orthophonie', es: 'Audiología y logopedia' },
  cardiothoracic_surgery: { fr: 'Chirurgie cardiothoracique', es: 'Cirugía cardiaca y torácica' },
  diabetes_endocrinology: { fr: 'Diabétologie et endocrinologie', es: 'Diabetes y endocrinología' },
  emergency_medicine: { fr: "Médecine d'urgence", es: 'Medicina de urgencias' },
  family_medicine: { fr: 'Médecine familiale', es: 'Medicina familiar' },
  gastroenterology: { fr: 'Gastro-entérologie', es: 'Gastroenterología' },
  general_surgery: { fr: 'Chirurgie générale', es: 'Cirugía general' },
  geriatrics: { fr: 'Gériatrie', es: 'Geriatría' },
  haematology: { fr: 'Hématologie', es: 'Hematología' },
  infectious_diseases: { fr: 'Maladies infectieuses', es: 'Enfermedades infecciosas' },
  nephrology: { fr: 'Néphrologie', es: 'Nefrología' },
  neurology: { fr: 'Neurologie', es: 'Neurología' },
  neurosurgery: { fr: 'Neurochirurgie', es: 'Neurocirugía' },
  nutrition: { fr: 'Nutrition et diététique', es: 'Nutrición y dietética' },
  oncology: { fr: 'Oncologie', es: 'Oncología' },
  pain_management: { fr: 'Gestion de la douleur', es: 'Tratamiento del dolor' },
  physiotherapy: { fr: 'Kinésithérapie', es: 'Fisioterapia' },
  plastic_surgery: { fr: 'Chirurgie plastique et esthétique', es: 'Cirugía plástica y estética' },
  pulmonology: { fr: 'Pneumologie', es: 'Neumología' },
  radiology: { fr: 'Radiologie', es: 'Radiología' },
  rheumatology: { fr: 'Rhumatologie', es: 'Reumatología' },
  sports_medicine: { fr: 'Médecine du sport', es: 'Medicina deportiva' },
  vascular_surgery: { fr: 'Chirurgie vasculaire', es: 'Cirugía vascular' },
};

/** Care-type category labels (catalog.service CARE_TYPE_LABELS + DENTAL_LABELS). */
const CARE_TYPES: DraftSection = {
  DOCTORS: { fr: 'Médecins', es: 'Médicos' },
  PHYSIOTHERAPY: { fr: 'Kinésithérapie', es: 'Fisioterapia' },
  HOME_NURSING: { fr: 'Soins infirmiers à domicile', es: 'Enfermería a domicilio' },
  DENTAL: { fr: 'Dentaire', es: 'Dental' },
};

/** Profession-naming badges (catalog.service PROFESSION_BADGES). */
const PROFESSION_BADGES: DraftSection = {
  PHYSICIAN: { fr: 'Médecin vérifié', es: 'Médico verificado' },
  DENTIST: { fr: 'Dentiste vérifié', es: 'Dentista verificado' },
  PHYSIOTHERAPIST: { fr: 'Kinésithérapeute vérifié', es: 'Fisioterapeuta verificado' },
  NURSE: { fr: 'Infirmier vérifié', es: 'Enfermero verificado' },
};

/** Provider widget shell (embed.controller TEXT + callback + sandbox page). */
const EMBED: DraftSection = {
  denied: { fr: 'Ce formulaire de réservation ne peut pas être affiché sur ce site web.', es: 'Este formulario de reserva no se puede mostrar en este sitio web.' },
  missing: { fr: 'Ce formulaire de réservation est introuvable.', es: 'No se encontró este formulario de reserva.' },
  off: { fr: 'La réservation en ligne est momentanément suspendue.', es: 'La reserva en línea está suspendida en este momento.' },
  embedded: { fr: 'Ce formulaire de réservation doit être intégré dans une page.', es: 'Este formulario de reserva debe integrarse en una página.' },
  nojs: { fr: 'La réservation en ligne nécessite JavaScript.', es: 'La reserva en línea necesita JavaScript.' },
  title: { fr: 'Prendre rendez-vous', es: 'Reservar una cita' },
  unavailable: { fr: "La réservation en ligne n'est pas disponible pour le moment.", es: 'La reserva en línea no está disponible en este momento.' },
  callbackClose: { fr: 'Vous pouvez fermer cette fenêtre.', es: 'Puede cerrar esta ventana.' },
};

const SANDBOX: DraftSection = {
  h: { fr: 'Bac à sable du widget de réservation', es: 'Entorno de pruebas del widget de reserva' },
  p: {
    fr: "Une page de démonstration sur le domaine du widget lui-même. Les réservations sont réelles mais utilisent des prestataires de test. Pour publier sur votre site, ajoutez l'origine de votre site sous « Sites autorisés » dans les paramètres Growth de votre clinique.",
    es: 'Una página de demostración en el propio dominio del widget. Las reservas son reales pero usan proveedores de prueba. Para publicar en su sitio, añada el origen de su sitio en «Sitios permitidos» en la configuración de Growth de su clínica.',
  },
  live: { fr: 'Widget en direct', es: 'Widget en vivo' },
  snip: { fr: "Extraits d'intégration", es: 'Fragmentos de inserción' },
  rolling: { fr: 'Script (dernière version)', es: 'Script (última versión)' },
  pinned: { fr: 'Script (épinglé avec SRI)', es: 'Script (fijado con SRI)' },
  ifr: { fr: 'iframe simple (sans SDK)', es: 'iframe simple (sin SDK)' },
  ao: { fr: 'Sites autorisés configurés', es: 'Sitios permitidos configurados' },
};

/** Nursing quick-launch seed copy (provider-site-nursing/nursing-preset.ts), keyed by the English source string. */
const NURSING_PRESET: DraftSection = {
  'Qualified nurses at your door': { fr: 'Des infirmiers qualifiés à votre porte', es: 'Enfermeros cualificados en su puerta' },
  'Home care services': { fr: 'Services de soins à domicile', es: 'Servicios de atención a domicilio' },
  'Request a home visit': { fr: 'Demander une visite à domicile', es: 'Solicitar una visita a domicilio' },
  'Services and prices': { fr: 'Services et tarifs', es: 'Servicios y precios' },
  'What we do at home': { fr: 'Ce que nous faisons à domicile', es: 'Lo que hacemos en casa' },
  'Areas we cover': { fr: 'Zones couvertes', es: 'Zonas que cubrimos' },
  'Check your area': { fr: 'Vérifiez votre secteur', es: 'Compruebe su zona' },
  'Visit hours': { fr: 'Horaires des visites', es: 'Horario de las visitas' },
  'Packages and recurring visits': { fr: 'Forfaits et visites récurrentes', es: 'Paquetes y visitas periódicas' },
  'Visit packages': { fr: 'Forfaits de visites', es: 'Paquetes de visitas' },
  'Request a visit': { fr: 'Demander une visite', es: 'Solicitar una visita' },
  'Tell us your area and preferred time': { fr: "Indiquez-nous votre secteur et l'heure souhaitée", es: 'Indíquenos su zona y la hora preferida' },
  'Good to know': { fr: 'Bon à savoir', es: 'Información útil' },
  'Is my request a confirmed visit?': { fr: 'Ma demande correspond-elle à une visite confirmée ?', es: '¿Mi solicitud es una visita confirmada?' },
  'No. A request is reviewed first, then a nurse accepts it, then you confirm.': { fr: "Non. Une demande est d'abord examinée, puis un infirmier l'accepte, puis vous confirmez.", es: 'No. Primero se revisa una solicitud, después la acepta un enfermero y luego usted confirma.' },
  'Where do I give my address?': { fr: 'Où dois-je indiquer mon adresse ?', es: '¿Dónde indico mi dirección?' },
  'Only in the secure Kiorly page after you send the request, never on this page.': { fr: "Uniquement dans la page sécurisée Kiorly après l'envoi de la demande, jamais sur cette page.", es: 'Solo en la página segura de Kiorly después de enviar la solicitud, nunca en esta página.' },
  'Request for a family member': { fr: 'Demande pour un membre de la famille', es: 'Solicitud para un familiar' },
  'Sign in to request for a family member': { fr: 'Connectez-vous pour faire une demande pour un membre de votre famille', es: 'Inicie sesión para solicitar una visita para un familiar' },
};

/** Provider site engine UI strings (clinic insurer-list note). Provider-authored content stays in the site model (ar/en/fr/es). */
const PROVIDER_SITES: DraftSection = {
  insurerNote: {
    fr: "L'acceptation est confirmée par la clinique lors de la visite ; il s'agit de la liste publiée par la clinique.",
    es: 'La aceptación se confirma con la clínica en la visita; esta es la lista publicada por la clínica.',
  },
};

/** Provider notification drafts. Review-only: the contract's messaging domain serves only HUMAN_REVIEWED text, so none of these is sent. */
const NOTIFICATIONS: Record<string, DraftSection> = {
  partnerOnboardingEmail: {
    SUBMITTED: { fr: "Nous avons reçu votre demande de connexion à Kiorly. Notre équipe l'examine dans la console Kiorly ; vous pouvez suivre chaque étape dans les paramètres de votre produit.", es: 'Hemos recibido su solicitud para conectarse a Kiorly. Nuestro equipo la revisa en la consola de Kiorly; puede seguir cada paso en la configuración de su producto.' },
    CHANGES_REQUESTED: { fr: "Kiorly doit apporter une modification avant de connecter votre organisation. Ouvrez « Connexion à Kiorly » dans vos paramètres pour plus de détails.", es: 'Kiorly necesita un cambio antes de conectar su organización. Abra «Conectar con Kiorly» en su configuración para ver los detalles.' },
    REJECTED: { fr: "Votre demande de connexion à Kiorly n'a pas été approuvée. Ouvrez « Connexion à Kiorly » dans vos paramètres pour en voir le motif.", es: 'Su solicitud de conexión con Kiorly no fue aprobada. Abra «Conectar con Kiorly» en su configuración para ver el motivo.' },
    LIVE: { fr: 'Vous êtes maintenant en ligne sur Kiorly. Les patients peuvent désormais vous trouver et réserver auprès de vous.', es: 'Ya está activo en Kiorly. Ahora los pacientes pueden encontrarle y reservar con usted.' },
    PAUSED: { fr: "Votre fiche Kiorly est suspendue. Ouvrez « Connexion à Kiorly » dans vos paramètres pour plus de détails.", es: 'Su ficha de Kiorly está pausada. Abra «Conectar con Kiorly» en su configuración para ver los detalles.' },
    SUBJECT_CONNECT: { fr: 'Se connecter à Kiorly', es: 'Conectarse a Kiorly' },
    SUBJECT_GUIDE: { fr: "Guide d'intégration", es: 'Guía de incorporación' },
  },
  guidedOnboarding: {
    SUBMITTED: { fr: "Nous avons reçu votre demande de connexion à Kiorly. Étapes suivantes : téléversez les documents de licence, confirmez le libellé de versement et attendez l'examen par nos équipes. Les fixtures n'approuvent jamais automatiquement les identifiants.", es: 'Hemos recibido su solicitud de conexión con Kiorly. Siguientes pasos: suba los documentos de licencia, confirme la etiqueta de pago y espere la revisión del equipo. Las fixtures nunca aprueban credenciales automáticamente.' },
    DOC_HINT: { fr: 'Documents requis pour votre secteur : {{docs}}. Registres requis : {{creds}}.', es: 'Documentos requeridos para su sector: {{docs}}. Registros requeridos: {{creds}}.' },
    CHANGES_REQUESTED: { fr: "Kiorly doit apporter une modification avant la mise en ligne. Ouvrez « Connexion » dans les paramètres de votre produit pour en voir le motif, puis soumettez à nouveau.", es: 'Kiorly necesita un cambio antes de la activación. Abra «Conectar» en la configuración de su producto para ver el motivo y vuelva a enviar la solicitud.' },
    LIVE: { fr: 'Vous êtes maintenant en ligne sur Kiorly. Les patients peuvent vous trouver et réserver auprès de vous.', es: 'Ya está activo en Kiorly. Los pacientes pueden encontrarle y reservar con usted.' },
  },
  providerOpsMessages: {
    DOCUMENTS_NEEDED_SUBJECT: { fr: 'Documents requis pour votre demande', es: 'Documentos necesarios para su solicitud' },
    DOCUMENTS_NEEDED_BODY: { fr: 'Certains documents sont encore nécessaires pour la demande {ref}. Veuillez vous connecter à Kiorly pour les téléverser.', es: 'Aún se necesitan algunos documentos para la solicitud {ref}. Inicie sesión en Kiorly para subirlos.' },
    RESUBMIT_DOCUMENT_SUBJECT: { fr: 'Veuillez téléverser à nouveau un document', es: 'Vuelva a subir un documento' },
    RESUBMIT_DOCUMENT_BODY: { fr: "Nous n'avons pas pu accepter un document de la demande {ref}. Veuillez vous connecter à Kiorly et téléverser une copie claire et à jour.", es: 'No pudimos aceptar un documento de la solicitud {ref}. Inicie sesión en Kiorly y suba una copia clara y actualizada.' },
    UNDER_REVIEW_SUBJECT: { fr: "Votre demande est en cours d'examen", es: 'Su solicitud está en revisión' },
    UNDER_REVIEW_BODY: { fr: "La demande {ref} est en cours d'examen par notre équipe. Nous vous contacterons si autre chose est nécessaire.", es: 'Nuestro equipo está revisando la solicitud {ref}. Nos pondremos en contacto si se necesita algo más.' },
  },
  providerSuccess: {
    ABANDONED_ONBOARDING_BODY: { fr: "{org} : votre demande Kiorly vous attend. Ouvrez la page d'intégration pour terminer l'étape suivante ; le guide d'aide sur place vous accompagne en quelques minutes.", es: '{org}: su solicitud de Kiorly le está esperando. Abra la página de incorporación para completar el siguiente paso; la guía de ayuda le orienta en unos minutos.' },
    ABANDONED_ONBOARDING_SUBJECT: { fr: 'Terminez votre demande Kiorly', es: 'Complete su solicitud de Kiorly' },
    INCOMPLETE_SETUP_BODY: { fr: '{org} : quelques éléments de configuration sont encore ouverts, certaines fonctionnalités sont donc limitées. Ouvrez votre liste de configuration pour voir ce qui reste ; la plupart des éléments prennent une minute.', es: '{org}: aún quedan algunos elementos de configuración abiertos, por lo que algunas funciones están limitadas. Abra su lista de configuración para ver qué falta; la mayoría de los elementos tardan un minuto.' },
    INCOMPLETE_SETUP_SUBJECT: { fr: 'Terminez votre configuration', es: 'Complete su configuración' },
    UNACCEPTED_INVITES_BODY: { fr: "{org} : certaines invitations d'équipe n'ont pas encore été acceptées. Rappelez-le à votre équipe ou renvoyez les invitations depuis la page du personnel.", es: '{org}: algunas invitaciones del equipo aún no se han aceptado. Recuerde a su equipo o reenvíe las invitaciones desde la página del personal.' },
    UNACCEPTED_INVITES_SUBJECT: { fr: "Invitations d'équipe en attente", es: 'Invitaciones del equipo pendientes' },
    MISSING_CATALOGUE_BODY: { fr: '{org} : les patients ne peuvent pas encore réserver chez vous car vos services ou tarifs sont manquants. Ajoutez-les depuis la page des services ; nous vous recommandons de commencer par votre service le plus demandé.', es: '{org}: los pacientes aún no pueden reservar con usted porque faltan sus servicios o precios. Añádalos desde la página de servicios; recomendamos empezar por el servicio más solicitado.' },
    MISSING_CATALOGUE_SUBJECT: { fr: 'Ajoutez vos services', es: 'Añada sus servicios' },
    MISSING_AVAILABILITY_BODY: { fr: "{org} : aucun créneau n'est ouvert pour que les patients réservent. Ajoutez vos heures de travail depuis la page du planning pour apparaître dans la recherche.", es: '{org}: no hay horas disponibles para que los pacientes reserven. Añada su horario desde la página de agenda para aparecer en la búsqueda.' },
    MISSING_AVAILABILITY_SUBJECT: { fr: 'Ajoutez vos heures de travail', es: 'Añada su horario' },
    INACTIVE_LISTING_BODY: { fr: "{org} : votre fiche Kiorly est suspendue, les patients ne peuvent donc pas vous trouver. Ouvrez les paramètres de votre fiche pour la réactiver lorsque vous serez prêt.", es: '{org}: su ficha de Kiorly está pausada, por lo que los pacientes no pueden encontrarle. Abra la configuración de su ficha para volver a activarla cuando esté listo.' },
    INACTIVE_LISTING_SUBJECT: { fr: 'Votre fiche est suspendue', es: 'Su ficha está pausada' },
  },
};

export const PROVIDER_COPY = {
  specialties: SPECIALTIES,
  careTypes: CARE_TYPES,
  professionBadges: PROFESSION_BADGES,
  catalogExplanations: {
    outOfCoverage: {
      fr: 'Ce prestataire ne se déplace pas encore dans votre quartier. Choisissez une autre adresse ou un autre prestataire.',
      es: 'Este proveedor aún no visita su distrito. Elija otra dirección u otro proveedor.',
    },
  } as DraftSection,
  embed: EMBED,
  sandbox: SANDBOX,
  nursingPreset: NURSING_PRESET,
  providerSites: PROVIDER_SITES,
  notifications: NOTIFICATIONS,
} as const;

/**
 * Held list: clinical, consent, financial and legal copy is NOT machine-translated. These keys have no fr/es draft and the existing
 * en/ar source stays in force until a qualified native reviewer signs a reviewed translation.
 */
export const HELD_COPY = {
  widget: {
    consent: { domain: 'consent', reason: 'Consent wording that shares identity and phone with the clinic.' },
    consentDraft: { domain: 'legal', reason: 'Legal review status of the consent wording.' },
    reminders: { domain: 'consent', reason: 'Optional appointment-reminder consent.' },
    analytics: { domain: 'consent', reason: 'Optional anonymous-analytics opt-in.' },
    deposit: { domain: 'financial', reason: 'Deposit payment call to action.' },
    depositNote: { domain: 'financial', reason: 'Deposit payment term.' },
  },
  providerOpsMessages: {
    CREDENTIAL_RENEWAL: { domain: 'legal', reason: 'Licence and registration renewal notice (regulatory).' },
    AGREEMENT_REMINDER: { domain: 'legal', reason: 'Agreement signature reminder (legal document).' },
    PAYMENT_SETUP_REMINDER: { domain: 'financial', reason: 'Payment setup reminder.' },
    APPEAL_RECEIVED: { domain: 'legal', reason: 'Appeal acknowledgement.' },
    APPEAL_DECIDED: { domain: 'legal', reason: 'Appeal decision notice.' },
  },
  providerSuccess: {
    SUBSCRIPTION_ISSUE: { domain: 'financial', reason: 'Plan/subscription notice.' },
  },
  homecareFamilyShare: {
    statusText: { domain: 'clinical', reason: 'Home-visit status wording shared with family contacts (clinical/consent).' },
    familyInvite: { domain: 'consent', reason: 'Family visit-status sharing invite.' },
    familyUpdate: { domain: 'consent', reason: 'Family visit-status update.' },
  },
  catalog: {
    emergencyGuidance: { domain: 'clinical', reason: 'Emergency safety guidance needs CMO and native clinical reviewer approval (emergency keywords: fr CMO, es native clinical reviewer).' },
  },
  providerSites: {
    pharmacyCancellationTerms: { domain: 'legal', reason: 'Cancellation and refund terms published on pharmacy sites.' },
    clinicFollowUpPromise: { domain: 'clinical', reason: 'Follow-up eligibility wording (clinical).' },
    clinicRefundRule: { domain: 'financial', reason: 'Deposit refund rule.' },
    labPanelNames: { domain: 'clinical', reason: 'Lab panel/test names are clinical catalogue content.' },
    cancellationPolicy: { domain: 'legal', reason: 'Provider-authored cancellation policy.' },
  },
} as const;

/** Lookup one draft string. Returns undefined for held keys and unknown keys. */
export function providerDraft(section: DraftSection, key: string, locale: DraftLocale): string | undefined {
  const row = section[key];
  return row ? row[locale] : undefined;
}

export function specialtyDraft(code: string, locale: DraftLocale): string | undefined {
  return providerDraft(SPECIALTIES, code, locale);
}

export function careTypeDraft(code: string, locale: DraftLocale): string | undefined {
  return providerDraft(CARE_TYPES, code, locale);
}

export function professionBadgeDraft(code: string, locale: DraftLocale): string | undefined {
  return providerDraft(PROFESSION_BADGES, code, locale);
}

export function embedDraft(key: string, locale: DraftLocale): string | undefined {
  return providerDraft(EMBED, key, locale);
}

export function sandboxDraft(key: string, locale: DraftLocale): string | undefined {
  return providerDraft(SANDBOX, key, locale);
}

export function nursingPresetDraft(en: string, locale: DraftLocale): string | undefined {
  return providerDraft(NURSING_PRESET, en, locale);
}

export function providerSiteDraft(key: string, locale: DraftLocale): string | undefined {
  return providerDraft(PROVIDER_SITES, key, locale);
}

export function notificationDraft(group: keyof typeof NOTIFICATIONS, key: string, locale: DraftLocale): string | undefined {
  return providerDraft(NOTIFICATIONS[group], key, locale);
}

/** All draft strings flattened for coverage/validation tests: `<section>.<key>` -> { fr, es }. */
export function flattenProviderDrafts(): Record<string, BilingualDraft> {
  const out: Record<string, BilingualDraft> = {};
  const add = (prefix: string, s: DraftSection) => { for (const [k, v] of Object.entries(s)) out[`${prefix}.${k}`] = v; };
  add('specialties', SPECIALTIES); add('careTypes', CARE_TYPES); add('professionBadges', PROFESSION_BADGES);
  add('catalogExplanations', PROVIDER_COPY.catalogExplanations); add('embed', EMBED); add('sandbox', SANDBOX);
  add('nursingPreset', NURSING_PRESET); add('providerSites', PROVIDER_SITES);
  for (const [group, section] of Object.entries(NOTIFICATIONS)) add(`notifications.${group}`, section);
  return out;
}
