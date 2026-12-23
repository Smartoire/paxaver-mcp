/**
 * Static, versioned content for the anonymous public info tools (#5450):
 * school_food_programs and how_to_join.
 *
 * Like the family benefits content (#5448) this module versions and
 * reviews with the code — there is no database or backend route behind
 * the curated items. Every item carries its source URL and the date the
 * text was verified against that source; an item whose asOf date is more
 * than PUBLIC_INFO_STALE_AFTER_DAYS old is flagged stale at serve time.
 *
 * Rules the content must keep:
 * - English is the source language; the other eight locales are
 *   translations of the same facts.
 * - No personal data is asked for, stored or logged, and no item gives a
 *   personal eligibility or approval verdict — the official page or the
 *   school decides.
 * - The school directory tools (find_school, school_profile,
 *   public_school_events) are NOT served from this module; they proxy
 *   the opt-in public routes on the regional backend.
 */

import type { McpCountry } from '../env.js';

/** The nine product locales (same set as apps/frontend/src/locales). */
export const PUBLIC_LOCALES = ['en', 'fr', 'es', 'zh', 'ar', 'hi', 'pa', 'tl', 'ur'] as const;
export type PublicLocale = (typeof PUBLIC_LOCALES)[number];

/** Bump when the content set changes; recorded in reports for review. */
export const PUBLIC_INFO_CONTENT_VERSION = '2026-12-22';

/** An item is stale once its asOf date is more than ~6 months old. */
export const PUBLIC_INFO_STALE_AFTER_DAYS = 183;

export function isPublicLocale(value: unknown): value is PublicLocale {
  return typeof value === 'string' && (PUBLIC_LOCALES as readonly string[]).includes(value);
}

export function isPublicCountry(value: unknown): value is McpCountry {
  return value === 'ca' || value === 'us' || value === 'mx';
}

/** The public Paxaver site per deployment country — the source for how_to_join. */
export const PUBLIC_SITE_URLS: Record<McpCountry, string> = {
  ca: 'https://paxaver.ca/',
  us: 'https://paxaver.com/',
  mx: 'https://paxaver.mx/',
};

/** True when asOf is more than ~6 months before `now` (ms). */
export function publicInfoIsStale(asOf: string, now: number = Date.now()): boolean {
  const verified = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(verified)) return true;
  return now - verified > PUBLIC_INFO_STALE_AFTER_DAYS * 86_400_000;
}

// --- school_food_programs -------------------------------------------------

export interface PublicProgramText {
  heading: string;
  summary: string;
}

export interface PublicProgramItem {
  id: string;
  /** Lowercase province codes the program applies to. */
  provinces: readonly string[];
  /** Deployment countries the item applies to. */
  countries: readonly McpCountry[];
  /** Locale → text. English is the source; other locales are translations. */
  text: Partial<Record<PublicLocale, PublicProgramText>>;
  /** Official page the facts were verified against. */
  sourceUrl: string;
  /** ISO date (YYYY-MM-DD) the text was last verified against sourceUrl. */
  asOf: string;
}

export interface ServedPublicProgramItem extends PublicProgramText {
  id: string;
  provinces: string[];
  sourceUrl: string;
  asOf: string;
  stale: boolean;
}

export const PUBLIC_INFO_AS_OF = '2026-12-22';
const AS_OF = PUBLIC_INFO_AS_OF;

export const PUBLIC_PROGRAM_ITEMS: readonly PublicProgramItem[] = [
  {
    id: 'alberta-school-nutrition-program',
    provinces: ['ab'],
    countries: ['ca'],
    sourceUrl: 'https://www.alberta.ca/school-nutrition-program',
    asOf: AS_OF,
    text: {
      en: {
        heading: 'Alberta School Nutrition Program',
        summary:
          'Alberta’s School Nutrition Program invests $20 million a year so school jurisdictions can offer students a daily nutritious meal that follows the Alberta Nutrition Guidelines for Children and Youth — reaching about 58,000 students in participating schools. In March 2025 the province also ratified the Canada-Alberta National School Food Program Agreement, which adds more than $43 million in federal funding over three years. Each school board decides locally how the funding is used, so ask the school or its parent advisory council how the meal program works at your school.',
      },
      fr: {
        heading: 'Programme de nutrition scolaire de l’Alberta',
        summary:
          'Le Programme de nutrition scolaire de l’Alberta investit 20 millions de dollars par année pour permettre aux commissions scolaires d’offrir aux élèves un repas nutritif chaque jour, conforme aux Lignes directrices sur la nutrition des enfants et des jeunes de l’Alberta — rejoignant environ 58 000 élèves dans les écoles participantes. En mars 2025, la province a aussi ratifié l’Accord Canada-Alberta sur le programme national d’alimentation scolaire, qui ajoute plus de 43 millions de dollars de fonds fédéraux sur trois ans. Chaque commission scolaire décide localement de l’utilisation des fonds; demandez à l’école ou à son conseil consultatif de parents comment le programme de repas fonctionne dans votre école.',
      },
    },
  },
  {
    id: 'alberta-nutrition-guidelines',
    provinces: ['ab'],
    countries: ['ca'],
    sourceUrl: 'https://open.alberta.ca/publications/5906406',
    asOf: AS_OF,
    text: {
      en: {
        heading: 'Alberta Nutrition Guidelines for Children and Youth',
        summary:
          'School meals in Alberta follow the Alberta Nutrition Guidelines for Children and Youth, which set the nutrition standards for food and drinks served in schools. The guidelines are published by Alberta Health Services and Alberta Education.',
      },
      fr: {
        heading: 'Lignes directrices sur la nutrition des enfants et des jeunes de l’Alberta',
        summary:
          'Les repas scolaires en Alberta suivent les Lignes directrices sur la nutrition des enfants et des jeunes de l’Alberta, qui établissent les normes nutritionnelles des aliments et des boissons servis dans les écoles. Les lignes directrices sont publiées par Alberta Health Services et Alberta Education.',
      },
    },
  },
];

/**
 * Serve one program item in the requested locale. Locales without a
 * translation fall back to English; the caller reports `locale` as the
 * locale actually served.
 */
export function programItemText(item: PublicProgramItem, locale: PublicLocale): PublicProgramText {
  return item.text[locale] ?? item.text.en ?? { heading: item.id, summary: '' };
}

export function presentProgramItem(
  item: PublicProgramItem,
  locale: PublicLocale,
  now: number = Date.now(),
): ServedPublicProgramItem {
  return {
    id: item.id,
    ...programItemText(item, locale),
    provinces: [...item.provinces],
    sourceUrl: item.sourceUrl,
    asOf: item.asOf,
    stale: publicInfoIsStale(item.asOf, now),
  };
}

// --- how_to_join ------------------------------------------------------------

export type PublicJoinTopic = 'parent' | 'pac';

export interface PublicJoinStep {
  heading: string;
  text: string;
}

export interface PublicJoinGuide {
  heading: string;
  summary: string;
  steps: readonly PublicJoinStep[];
  /** ISO date (YYYY-MM-DD) the text was last verified. */
  asOf: string;
}

export const PUBLIC_JOIN_TOPICS: readonly PublicJoinTopic[] = ['parent', 'pac'];

export function isPublicJoinTopic(value: unknown): value is PublicJoinTopic {
  return value === 'parent' || value === 'pac';
}

interface JoinGuideText {
  heading: string;
  summary: string;
  steps: readonly PublicJoinStep[];
}

const JOIN_GUIDES: Record<PublicLocale, Record<PublicJoinTopic, JoinGuideText>> = {
  en: {
    parent: {
      heading: 'Join Paxaver as a parent',
      summary:
        'There is no charge for family services on the web. One account covers lunch ordering, the school calendar and events, programs, volunteering and the family wallet.',
      steps: [
        {
          heading: 'Create your account',
          text: 'Go to paxaver.ca (Canada), paxaver.com (United States) or paxaver.mx (Mexico) and sign up with your email. There is no charge for family services on the web.',
        },
        {
          heading: 'Join your school',
          text: 'On the welcome screen choose Join a school and search for your school by name or city. Pick your school, then choose the Parent role — it lets you order lunch and manage your students.',
        },
        {
          heading: 'Add your student',
          text: 'Enter your student’s first name, last name and birthday. Classroom and teacher are optional. Allergy and dietary details you enter are shared with the school kitchen.',
        },
        {
          heading: 'Start using school services',
          text: 'When the school approves your request you can order hot lunch, see events and the calendar, sign up for programs and volunteer shifts, and manage the family wallet — or ask your own AI assistant through Paxaver MCP.',
        },
      ],
    },
    pac: {
      heading: 'Join Paxaver as a PAC volunteer',
      summary:
        'PAC membership on Paxaver lets you help run the parent advisory council — events, fundraising, volunteers and school announcements — from one account.',
      steps: [
        {
          heading: 'Create your account',
          text: 'Go to paxaver.ca (Canada), paxaver.com (United States) or paxaver.mx (Mexico) and sign up with your email. There is no charge for family services on the web.',
        },
        {
          heading: 'Join your school',
          text: 'Choose Join a school, find your school and pick the PAC Member role — the request is a volunteer request for the parent committee.',
        },
        {
          heading: 'Wait for PAC approval',
          text: 'Your PAC membership request stays pending until a PAC admin approves it. If you are taking over the PAC, the easiest path is to ask the previous PAC admin to transfer ownership to you; otherwise you can request school ownership with supporting documents.',
        },
        {
          heading: 'Help run the school',
          text: 'Once approved you can create events and volunteer shifts, run fundraising and event contributions, draft announcements for PAC approval, and view the school reports your role allows.',
        },
      ],
    },
  },
  fr: {
    parent: {
      heading: 'Rejoindre Paxaver en tant que parent',
      summary:
        'Les services familiaux sur le web sont sans frais. Un seul compte couvre les commandes de repas, le calendrier et les événements de l’école, les programmes, le bénévolat et le portefeuille familial.',
      steps: [
        {
          heading: 'Créez votre compte',
          text: 'Allez sur paxaver.ca (Canada), paxaver.com (États-Unis) ou paxaver.mx (Mexique) et inscrivez-vous avec votre courriel. Les services familiaux sur le web sont sans frais.',
        },
        {
          heading: 'Rejoignez votre école',
          text: 'Sur l’écran de bienvenue, choisissez Rejoindre une école et cherchez votre école par son nom ou sa ville. Sélectionnez votre école, puis choisissez le rôle Parent — il vous permet de commander les repas et de gérer vos élèves.',
        },
        {
          heading: 'Ajoutez votre élève',
          text: 'Entrez le prénom, le nom de famille et la date de naissance de votre élève. La classe et l’enseignant sont facultatifs. Les informations sur les allergies et le régime alimentaire que vous entrez sont partagées avec la cuisine de l’école.',
        },
        {
          heading: 'Utilisez les services de l’école',
          text: 'Lorsque l’école approuve votre demande, vous pouvez commander le repas chaud, voir les événements et le calendrier, vous inscrire aux programmes et aux quarts de bénévolat, et gérer le portefeuille familial — ou demander à votre propre assistant IA par Paxaver MCP.',
        },
      ],
    },
    pac: {
      heading: 'Rejoindre Paxaver en tant que bénévole du CEP',
      summary:
        'L’adhésion au CEP sur Paxaver vous permet d’aider à gérer le conseil consultatif de parents — événements, financement, bénévoles et annonces de l’école — à partir d’un seul compte.',
      steps: [
        {
          heading: 'Créez votre compte',
          text: 'Allez sur paxaver.ca (Canada), paxaver.com (États-Unis) ou paxaver.mx (Mexique) et inscrivez-vous avec votre courriel. Les services familiaux sur le web sont sans frais.',
        },
        {
          heading: 'Rejoignez votre école',
          text: 'Choisissez Rejoindre une école, trouvez votre école et sélectionnez le rôle Membre du CEP — la demande est une demande de bénévolat pour le comité de parents.',
        },
        {
          heading: 'Attendez l’approbation du CEP',
          text: 'Votre demande d’adhésion au CEP reste en attente jusqu’à ce qu’un administrateur du CEP l’approuve. Si vous prenez la relève du CEP, le chemin le plus simple est de demander à l’ancien administrateur du CEP de vous transférer la propriété; sinon, vous pouvez demander la propriété de l’école avec des documents justificatifs.',
        },
        {
          heading: 'Aidez à gérer l’école',
          text: 'Une fois approuvé, vous pouvez créer des événements et des quarts de bénévolat, gérer le financement et les contributions aux événements, rédiger des annonces pour approbation du CEP, et consulter les rapports de l’école permis par votre rôle.',
        },
      ],
    },
  },
  es: {
    parent: {
      heading: 'Únete a Paxaver como padre o madre',
      summary:
        'Los servicios familiares en la web no tienen costo. Una sola cuenta cubre los pedidos de almuerzo, el calendario y los eventos de la escuela, los programas, el voluntariado y la billetera familiar.',
      steps: [
        {
          heading: 'Crea tu cuenta',
          text: 'Ve a paxaver.ca (Canadá), paxaver.com (Estados Unidos) o paxaver.mx (México) y regístrate con tu correo electrónico. Los servicios familiares en la web no tienen costo.',
        },
        {
          heading: 'Únete a tu escuela',
          text: 'En la pantalla de bienvenida elige Unirse a una escuela y busca tu escuela por nombre o ciudad. Selecciona tu escuela y luego elige el rol de Padre o Madre — te permite pedir almuerzos y administrar a tus estudiantes.',
        },
        {
          heading: 'Agrega a tu estudiante',
          text: 'Ingresa el nombre, apellido y fecha de nacimiento de tu estudiante. El salón y el maestro son opcionales. Los datos de alergias y dieta que ingreses se comparten con la cocina de la escuela.',
        },
        {
          heading: 'Empieza a usar los servicios de la escuela',
          text: 'Cuando la escuela apruebe tu solicitud podrás pedir el almuerzo caliente, ver los eventos y el calendario, inscribirte en programas y turnos de voluntariado, y administrar la billetera familiar — o pedirle a tu propio asistente de IA a través de Paxaver MCP.',
        },
      ],
    },
    pac: {
      heading: 'Únete a Paxaver como voluntario del CAP',
      summary:
        'La membresía del CAP en Paxaver te permite ayudar a gestionar el consejo asesor de padres — eventos, recaudación de fondos, voluntarios y anuncios de la escuela — desde una sola cuenta.',
      steps: [
        {
          heading: 'Crea tu cuenta',
          text: 'Ve a paxaver.ca (Canadá), paxaver.com (Estados Unidos) o paxaver.mx (México) y regístrate con tu correo electrónico. Los servicios familiares en la web no tienen costo.',
        },
        {
          heading: 'Únete a tu escuela',
          text: 'Elige Unirse a una escuela, encuentra tu escuela y selecciona el rol de Miembro del CAP — la solicitud es una solicitud de voluntariado para el comité de padres.',
        },
        {
          heading: 'Espera la aprobación del CAP',
          text: 'Tu solicitud de membresía del CAP queda pendiente hasta que un administrador del CAP la apruebe. Si vas a tomar el control del CAP, la forma más fácil es pedir al administrador anterior del CAP que te transfiera la propiedad; si no, puedes solicitar la propiedad de la escuela con documentos de respaldo.',
        },
        {
          heading: 'Ayuda a gestionar la escuela',
          text: 'Una vez aprobado puedes crear eventos y turnos de voluntariado, gestionar la recaudación de fondos y las contribuciones a eventos, redactar anuncios para aprobación del CAP, y consultar los informes de la escuela que tu rol permite.',
        },
      ],
    },
  },
  zh: {
    parent: {
      heading: '以家长身份加入 Paxaver',
      summary: '网页版家庭服务不收费。一个账户涵盖午餐订购、学校日历和活动、课程项目、志愿服务和家庭钱包。',
      steps: [
        {
          heading: '创建账户',
          text: '前往 paxaver.ca（加拿大）、paxaver.com（美国）或 paxaver.mx（墨西哥），使用您的电子邮件注册。网页版家庭服务不收费。',
        },
        {
          heading: '加入您的学校',
          text: '在欢迎页面选择“加入学校”，按名称或城市搜索您的学校。选择学校后，选择“家长”角色——它允许您订购午餐并管理您的学生。',
        },
        {
          heading: '添加您的学生',
          text: '输入学生的名字、姓氏和生日。班级和老师是可选的。您输入的过敏和饮食信息会与学校食堂共享。',
        },
        {
          heading: '开始使用学校服务',
          text: '学校批准您的申请后，您就可以订购热午餐、查看活动和日历、报名课程和志愿班次，并管理家庭钱包——或通过 Paxaver MCP 使用您自己的 AI 助手。',
        },
      ],
    },
    pac: {
      heading: '以 PAC 志愿者身份加入 Paxaver',
      summary:
        '在 Paxaver 上加入 PAC 会员资格，让您可以从一个账户帮助运营家长咨询委员会——活动、筹款、志愿者和学校公告。',
      steps: [
        {
          heading: '创建账户',
          text: '前往 paxaver.ca（加拿大）、paxaver.com（美国）或 paxaver.mx（墨西哥），使用您的电子邮件注册。网页版家庭服务不收费。',
        },
        {
          heading: '加入您的学校',
          text: '选择“加入学校”，找到您的学校并选择“PAC 成员”角色——该请求是面向家长委员会的志愿者申请。',
        },
        {
          heading: '等待 PAC 批准',
          text: '您的 PAC 会员申请会一直待处理，直到 PAC 管理员批准。如果您要接管 PAC，最简单的方法是请上一任 PAC 管理员将所有权转让给您；否则，您可以出示证明文件申请学校所有权。',
        },
        {
          heading: '帮助运营学校',
          text: '获得批准后，您可以创建活动和志愿班次、管理筹款和活动捐款、起草供 PAC 批准的公告，并查看您角色允许的学校报表。',
        },
      ],
    },
  },
  ar: {
    parent: {
      heading: 'انضم إلى Paxaver كوالد',
      summary:
        'لا توجد رسوم على خدمات العائلة على الويب. حساب واحد يشمل طلبات الغداء وتقويم المدرسة والفعاليات والبرامج والتطوع ومحفظة العائلة.',
      steps: [
        {
          heading: 'أنشئ حسابك',
          text: 'انتقل إلى paxaver.ca (كندا) أو paxaver.com (الولايات المتحدة) أو paxaver.mx (المكسيك) وسجّل ببريدك الإلكتروني. لا توجد رسوم على خدمات العائلة على الويب.',
        },
        {
          heading: 'انضم إلى مدرستك',
          text: 'في شاشة الترحيب اختر «الانضمام إلى مدرسة» وابحث عن مدرستك بالاسم أو المدينة. اختر مدرستك ثم اختر دور «والد» — يتيح لك طلب الغداء وإدارة طلابك.',
        },
        {
          heading: 'أضف طالبك',
          text: 'أدخل الاسم الأول واسم العائلة وتاريخ ميلاد طالبك. الفصل والمعلم اختياريان. تُشارك تفاصيل الحساسية والنظام الغذائي التي تدخلها مع مطبخ المدرسة.',
        },
        {
          heading: 'ابدأ باستخدام خدمات المدرسة',
          text: 'عندما توافق المدرسة على طلبك يمكنك طلب الغداء الساخن ومشاهدة الفعاليات والتقويم والتسجيل في البرامج وورديات التطوع وإدارة محفظة العائلة — أو أن تطلب من مساعد الذكاء الاصطناعي الخاص بك عبر Paxaver MCP.',
        },
      ],
    },
    pac: {
      heading: 'انضم إلى Paxaver كمتطوع في PAC',
      summary:
        'تتيح لك عضوية PAC في Paxaver المساعدة في إدارة المجلس الاستشاري لأولياء الأمور — الفعاليات وجمع التبرعات والمتطوعين وإعلانات المدرسة — من حساب واحد.',
      steps: [
        {
          heading: 'أنشئ حسابك',
          text: 'انتقل إلى paxaver.ca (كندا) أو paxaver.com (الولايات المتحدة) أو paxaver.mx (المكسيك) وسجّل ببريدك الإلكتروني. لا توجد رسوم على خدمات العائلة على الويب.',
        },
        {
          heading: 'انضم إلى مدرستك',
          text: 'اختر «الانضمام إلى مدرسة» وابحث عن مدرستك واختر دور «عضو PAC» — الطلب هو طلب تطوع للجنة أولياء الأمور.',
        },
        {
          heading: 'انتظر موافقة PAC',
          text: 'يبقى طلب عضوية PAC معلقًا حتى يوافق عليه مسؤول PAC. إذا كنت تتولى إدارة PAC، فأبسط طريقة هي أن تطلب من مسؤول PAC السابق نقل الملكية إليك؛ وإلا يمكنك طلب ملكية المدرسة بمستندات داعمة.',
        },
        {
          heading: 'ساعد في إدارة المدرسة',
          text: 'بعد الموافقة يمكنك إنشاء الفعاليات وورديات التطوع وإدارة جمع التبرعات ومساهمات الفعاليات وصياغة الإعلانات لموافقة PAC وعرض تقارير المدرسة التي يسمح بها دورك.',
        },
      ],
    },
  },
  hi: {
    parent: {
      heading: 'Paxaver से पैरेंट के रूप में जुड़ें',
      summary:
        'वेब पर पारिवारिक सेवाओं के लिए कोई शुल्क नहीं है। एक खाता दोपहर के भोजन का ऑर्डर, स्कूल कैलेंडर और इवेंट, प्रोग्राम, स्वयंसेवा और पारिवारिक वॉलेट कवर करता है।',
      steps: [
        {
          heading: 'अपना खाता बनाएं',
          text: 'paxaver.ca (कनाडा), paxaver.com (संयुक्त राज्य अमेरिका) या paxaver.mx (मेक्सिको) पर जाएं और अपने ईमेल से साइन अप करें। वेब पर पारिवारिक सेवाओं के लिए कोई शुल्क नहीं है।',
        },
        {
          heading: 'अपने स्कूल से जुड़ें',
          text: 'स्वागत स्क्रीन पर «स्कूल से जुड़ें» चुनें और अपने स्कूल को नाम या शहर से खोजें। अपना स्कूल चुनें, फिर «पैरेंट» भूमिका चुनें — यह आपको लंच ऑर्डर करने और अपने छात्रों को प्रबंधित करने देता है।',
        },
        {
          heading: 'अपना छात्र जोड़ें',
          text: 'अपने छात्र का पहला नाम, उपनाम और जन्मदिन दर्ज करें। कक्षा और शिक्षक वैकल्पिक हैं। आपके द्वारा दर्ज एलर्जी और आहार संबंधी विवरण स्कूल की रसोई के साथ साझा किए जाते हैं।',
        },
        {
          heading: 'स्कूल सेवाओं का उपयोग शुरू करें',
          text: 'जब स्कूल आपके अनुरोध को स्वीकृत कर देता है तो आप गर्म लंच ऑर्डर कर सकते हैं, इवेंट और कैलेंडर देख सकते हैं, प्रोग्राम और स्वयंसेवा शिफ़्ट के लिए साइन अप कर सकते हैं, और पारिवारिक वॉलेट प्रबंधित कर सकते हैं — या Paxaver MCP के माध्यम से अपने AI असिस्टेंट से पूछ सकते हैं।',
        },
      ],
    },
    pac: {
      heading: 'Paxaver से PAC स्वयंसेवक के रूप में जुड़ें',
      summary:
        'Paxaver पर PAC सदस्यता आपको एक ही खाते से पेरेंट एडवाइज़री काउंसिल चलाने में मदद करने देती है — इवेंट, फंडरेज़िंग, स्वयंसेवक और स्कूल घोषणाएं।',
      steps: [
        {
          heading: 'अपना खाता बनाएं',
          text: 'paxaver.ca (कनाडा), paxaver.com (संयुक्त राज्य अमेरिका) या paxaver.mx (मेक्सिको) पर जाएं और अपने ईमेल से साइन अप करें। वेब पर पारिवारिक सेवाओं के लिए कोई शुल्क नहीं है।',
        },
        {
          heading: 'अपने स्कूल से जुड़ें',
          text: '«स्कूल से जुड़ें» चुनें, अपना स्कूल खोजें और «PAC सदस्य» भूमिका चुनें — अनुरोध अभिभावक समिति के लिए स्वयंसेवक अनुरोध है।',
        },
        {
          heading: 'PAC अनुमोदन की प्रतीक्षा करें',
          text: 'आपका PAC सदस्यता अनुरोध तब तक लंबित रहता है जब तक PAC व्यवस्थापक उसे स्वीकृत न कर दे। यदि आप PAC का प्रभार ले रहे हैं, तो सबसे आसान तरीका पिछले PAC व्यवस्थापक से स्वामित्व हस्तांतरित करने को कहना है; अन्यथा आप सहायक दस्तावेज़ों के साथ स्कूल स्वामित्व का अनुरोध कर सकते हैं।',
        },
        {
          heading: 'स्कूल चलाने में मदद करें',
          text: 'स्वीकृत होने के बाद आप इवेंट और स्वयंसेवक शिफ़्ट बना सकते हैं, फंडरेज़िंग और इवेंट योगदान प्रबंधित कर सकते हैं, PAC अनुमोदन के लिए घोषणाएं तैयार कर सकते हैं, और अपनी भूमिका द्वारा अनुमत स्कूल रिपोर्ट देख सकते हैं।',
        },
      ],
    },
  },
  pa: {
    parent: {
      heading: 'Paxaver ਨਾਲ ਮਾਪੇ ਵਜੋਂ ਜੁੜੋ',
      summary:
        'ਵੈੱਬ ਤੇ ਪਰਿਵਾਰਕ ਸੇਵਾਵਾਂ ਲਈ ਕੋਈ ਚਾਰਜ ਨਹੀਂ ਹੈ। ਇੱਕ ਖਾਤਾ ਦੁਪਹਿਰ ਦੇ ਖਾਣੇ ਦੇ ਆਰਡਰ, ਸਕੂਲ ਕੈਲੰਡਰ ਅਤੇ ਇਵੈਂਟ, ਪ੍ਰੋਗਰਾਮ, ਵਲੰਟੀਅਰਿੰਗ ਅਤੇ ਪਰਿਵਾਰਕ ਵਾਲਿਟ ਕਵਰ ਕਰਦਾ ਹੈ।',
      steps: [
        {
          heading: 'ਆਪਣਾ ਖਾਤਾ ਬਣਾਓ',
          text: 'paxaver.ca (ਕੈਨੇਡਾ), paxaver.com (ਸੰਯੁਕਤ ਰਾਜ) ਜਾਂ paxaver.mx (ਮੈਕਸੀਕੋ) ਤੇ ਜਾਓ ਅਤੇ ਆਪਣੇ ਈਮੇਲ ਨਾਲ ਸਾਈਨ ਅੱਪ ਕਰੋ। ਵੈੱਬ ਤੇ ਪਰਿਵਾਰਕ ਸੇਵਾਵਾਂ ਲਈ ਕੋਈ ਚਾਰਜ ਨਹੀਂ ਹੈ।',
        },
        {
          heading: 'ਆਪਣੇ ਸਕੂਲ ਨਾਲ ਜੁੜੋ',
          text: 'ਸੁਆਗਤ ਸਕ੍ਰੀਨ ਤੇ «ਸਕੂਲ ਨਾਲ ਜੁੜੋ» ਚੁਣੋ ਅਤੇ ਆਪਣੇ ਸਕੂਲ ਨੂੰ ਨਾਮ ਜਾਂ ਸ਼ਹਿਰ ਨਾਲ ਖੋਜੋ। ਆਪਣਾ ਸਕੂਲ ਚੁਣੋ, ਫਿਰ «ਮਾਪਾ» ਭੂਮਿਕਾ ਚੁਣੋ — ਇਹ ਤੁਹਾਨੂੰ ਖਾਣਾ ਆਰਡਰ ਕਰਨ ਅਤੇ ਆਪਣੇ ਵਿਦਿਆਰਥੀਆਂ ਨੂੰ ਪ੍ਰਬੰਧਿਤ ਕਰਨ ਦਿੰਦੀ ਹੈ।',
        },
        {
          heading: 'ਆਪਣਾ ਵਿਦਿਆਰਥੀ ਜੋੜੋ',
          text: 'ਆਪਣੇ ਵਿਦਿਆਰਥੀ ਦਾ ਪਹਿਲਾ ਨਾਮ, ਆਖਰੀ ਨਾਮ ਅਤੇ ਜਨਮਦਿਨ ਦਰਜ ਕਰੋ। ਕਲਾਸ ਅਤੇ ਅਧਿਆਪਕ ਵਿਕਲਪਿਕ ਹਨ। ਤੁਸੀਂ ਦਰਜ ਕੀਤੀਆਂ ਐਲਰਜੀ ਅਤੇ ਖੁਰਾਕ ਸੰਬੰਧੀ ਵੇਰਵੇ ਸਕੂਲ ਦੀ ਰਸੋਈ ਨਾਲ ਸਾਂਝੇ ਕੀਤੇ ਜਾਂਦੇ ਹਨ।',
        },
        {
          heading: 'ਸਕੂਲ ਸੇਵਾਵਾਂ ਵਰਤਣੀ ਸ਼ੁਰੂ ਕਰੋ',
          text: 'ਜਦੋਂ ਸਕੂਲ ਤੁਹਾਡੀ ਬੇਨਤੀ ਮਨਜ਼ੂਰ ਕਰ ਦਿੰਦਾ ਹੈ ਤਾਂ ਤੁਸੀਂ ਗਰਮ ਖਾਣਾ ਆਰਡਰ ਕਰ ਸਕਦੇ ਹੋ, ਇਵੈਂਟ ਅਤੇ ਕੈਲੰਡਰ ਦੇਖ ਸਕਦੇ ਹੋ, ਪ੍ਰੋਗਰਾਮ ਅਤੇ ਵਲੰਟੀਅਰ ਸ਼ਿਫ਼ਟਾਂ ਲਈ ਸਾਈਨ ਅੱਪ ਕਰ ਸਕਦੇ ਹੋ, ਅਤੇ ਪਰਿਵਾਰਕ ਵਾਲਿਟ ਪ੍ਰਬੰਧਿਤ ਕਰ ਸਕਦੇ ਹੋ — ਜਾਂ Paxaver MCP ਰਾਹੀਂ ਆਪਣੇ AI ਸਹਾਇਕ ਨੂੰ ਪੁੱਛ ਸਕਦੇ ਹੋ।',
        },
      ],
    },
    pac: {
      heading: 'Paxaver ਨਾਲ PAC ਵਲੰਟੀਅਰ ਵਜੋਂ ਜੁੜੋ',
      summary:
        'Paxaver ਤੇ PAC ਮੈਂਬਰਸ਼ਿਪ ਤੁਹਾਨੂੰ ਇੱਕ ਖਾਤੇ ਤੋਂ ਮਾਪਿਆਂ ਦੀ ਸਲਾਹਕਾਰ ਕੌਂਸਲ ਚਲਾਉਣ ਵਿੱਚ ਮਦਦ ਦਿੰਦੀ ਹੈ — ਇਵੈਂਟ, ਫੰਡਰੇਜ਼ਿੰਗ, ਵਲੰਟੀਅਰ ਅਤੇ ਸਕੂਲ ਘੋਸ਼ਣਾਵਾਂ।',
      steps: [
        {
          heading: 'ਆਪਣਾ ਖਾਤਾ ਬਣਾਓ',
          text: 'paxaver.ca (ਕੈਨੇਡਾ), paxaver.com (ਸੰਯੁਕਤ ਰਾਜ) ਜਾਂ paxaver.mx (ਮੈਕਸੀਕੋ) ਤੇ ਜਾਓ ਅਤੇ ਆਪਣੇ ਈਮੇਲ ਨਾਲ ਸਾਈਨ ਅੱਪ ਕਰੋ। ਵੈੱਬ ਤੇ ਪਰਿਵਾਰਕ ਸੇਵਾਵਾਂ ਲਈ ਕੋਈ ਚਾਰਜ ਨਹੀਂ ਹੈ।',
        },
        {
          heading: 'ਆਪਣੇ ਸਕੂਲ ਨਾਲ ਜੁੜੋ',
          text: '«ਸਕੂਲ ਨਾਲ ਜੁੜੋ» ਚੁਣੋ, ਆਪਣਾ ਸਕੂਲ ਲੱਭੋ ਅਤੇ «PAC ਮੈਂਬਰ» ਭੂਮਿਕਾ ਚੁਣੋ — ਬੇਨਤੀ ਮਾਪਿਆਂ ਦੀ ਕਮੇਟੀ ਲਈ ਵਲੰਟੀਅਰ ਬੇਨਤੀ ਹੈ।',
        },
        {
          heading: 'PAC ਮਨਜ਼ੂਰੀ ਦੀ ਉਡੀਕ ਕਰੋ',
          text: 'ਤੁਹਾਡੀ PAC ਮੈਂਬਰਸ਼ਿਪ ਬੇਨਤੀ ਤਦ ਤੱਕ ਲੰਬਦੀ ਰਹਿੰਦੀ ਹੈ ਜਦੋਂ ਤੱਕ PAC ਪ੍ਰਸ਼ਾਸਕ ਇਸਨੂੰ ਮਨਜ਼ੂਰ ਨਾ ਕਰੇ। ਜੇ ਤੁਸੀਂ PAC ਦਾ ਇੰਚਾਰਜ ਲੈ ਰਹੇ ਹੋ, ਤਾਂ ਸਭ ਤੋਂ ਆਸਾਨ ਤਰੀਕਾ ਪਿਛਲੇ PAC ਪ੍ਰਸ਼ਾਸਕ ਤੋਂ ਮਲਕੀਅਤ ਟ੍ਰਾਂਸਫਰ ਕਰਨ ਨੂੰ ਕਹਿਣਾ ਹੈ; ਨਹੀਂ ਤਾਂ ਤੁਸੀਂ ਸਹਾਇਕ ਦਸਤਾਵੇਜ਼ਾਂ ਨਾਲ ਸਕੂਲ ਮਲਕੀਅਤ ਦੀ ਬੇਨਤੀ ਕਰ ਸਕਦੇ ਹੋ।',
        },
        {
          heading: 'ਸਕੂਲ ਚਲਾਉਣ ਵਿੱਚ ਮਦਦ ਕਰੋ',
          text: 'ਮਨਜ਼ੂਰ ਹੋਣ ਤੋਂ ਬਾਅਦ ਤੁਸੀਂ ਇਵੈਂਟ ਅਤੇ ਵਲੰਟੀਅਰ ਸ਼ਿਫ਼ਟਾਂ ਬਣਾ ਸਕਦੇ ਹੋ, ਫੰਡਰੇਜ਼ਿੰਗ ਅਤੇ ਇਵੈਂਟ ਯੋਗਦਾਨ ਪ੍ਰਬੰਧਿਤ ਕਰ ਸਕਦੇ ਹੋ, PAC ਮਨਜ਼ੂਰੀ ਲਈ ਘੋਸ਼ਣਾਵਾਂ ਤਿਆਰ ਕਰ ਸਕਦੇ ਹੋ, ਅਤੇ ਆਪਣੀ ਭੂਮਿਕਾ ਵੱਲੋਂ ਮਨਜ਼ੂਰ ਸਕੂਲ ਰਿਪੋਰਟਾਂ ਦੇਖ ਸਕਦੇ ਹੋ।',
        },
      ],
    },
  },
  tl: {
    parent: {
      heading: 'Sumali sa Paxaver bilang magulang',
      summary:
        'Walang bayad ang mga serbisyo ng pamilya sa web. Isang account ang sumasaklaw sa pag-order ng tanghalian, sa kalendaryo at mga event ng paaralan, sa mga programa, sa boluntaryo, at sa pitaka ng pamilya.',
      steps: [
        {
          heading: 'Gumawa ng account',
          text: 'Pumunta sa paxaver.ca (Canada), paxaver.com (United States) o paxaver.mx (Mexico) at mag-sign up gamit ang iyong email. Walang bayad ang mga serbisyo ng pamilya sa web.',
        },
        {
          heading: 'Sumali sa iyong paaralan',
          text: 'Sa welcome screen, piliin ang Sumali sa paaralan at hanapin ang iyong paaralan ayon sa pangalan o lungsod. Piliin ang iyong paaralan, pagkatapos ay piliin ang role na Magulang — hinahayaan ka nitong mag-order ng tanghalian at pamahalaan ang iyong mga estudyante.',
        },
        {
          heading: 'Idagdag ang iyong estudyante',
          text: 'Ilagay ang first name, apelyido, at kaarawan ng iyong estudyante. Opsyonal ang classroom at guro. Ang mga detalye ng allergy at diyeta na ilalagay mo ay ibinabahagi sa kusina ng paaralan.',
        },
        {
          heading: 'Simulan ang paggamit ng mga serbisyo ng paaralan',
          text: 'Kapag naaprubahan ng paaralan ang iyong kahilingan, maaari kang mag-order ng mainit na tanghalian, makita ang mga event at kalendaryo, mag-sign up sa mga programa at shift ng boluntaryo, at pamahalaan ang pitaka ng pamilya — o itanong sa sarili mong AI assistant sa pamamagitan ng Paxaver MCP.',
        },
      ],
    },
    pac: {
      heading: 'Sumali sa Paxaver bilang boluntaryo ng PAC',
      summary:
        'Ang PAC membership sa Paxaver ay nagbibigay-daan sa iyo na tulungan ang pamamahala ng parent advisory council — mga event, fundraising, boluntaryo, at anunsyo ng paaralan — mula sa isang account.',
      steps: [
        {
          heading: 'Gumawa ng account',
          text: 'Pumunta sa paxaver.ca (Canada), paxaver.com (United States) o paxaver.mx (Mexico) at mag-sign up gamit ang iyong email. Walang bayad ang mga serbisyo ng pamilya sa web.',
        },
        {
          heading: 'Sumali sa iyong paaralan',
          text: 'Piliin ang Sumali sa paaralan, hanapin ang iyong paaralan, at piliin ang role na Miyembro ng PAC — ang kahilingan ay kahilingan ng boluntaryo para sa komite ng mga magulang.',
        },
        {
          heading: 'Hintayin ang pag-apruba ng PAC',
          text: 'Nananatiling nakabinbin ang iyong kahilingan ng PAC membership hanggang aprubahan ito ng isang PAC admin. Kung inaako mo ang PAC, ang pinakamadaling paraan ay hilingin sa nakaraang PAC admin na ilipat sa iyo ang pagmamay-ari; kung hindi, maaari kang humiling ng pagmamay-ari sa paaralan na may mga kasamang dokumento.',
        },
        {
          heading: 'Tulungan ang pamamahala ng paaralan',
          text: 'Kapag naaprubahan, maaari kang gumawa ng mga event at shift ng boluntaryo, pamahalaan ang fundraising at mga kontribusyon sa event, mag-draft ng mga anunsyo para sa pag-apruba ng PAC, at tingnan ang mga ulat ng paaralan na pinapayagan ng iyong role.',
        },
      ],
    },
  },
  ur: {
    parent: {
      heading: 'Paxaver میں بطور والد شامل ہوں',
      summary:
        'ویب پر خاندانی خدمات کے لیے کوئی چارج نہیں ہے۔ ایک اکاؤنٹ دوپہر کے کھانے کے آرڈر، اسکول کیلنڈر اور تقریبات، پروگراموں، رضاکارانہ خدمات اور خاندانی والیٹ کو احاطہ کرتا ہے۔',
      steps: [
        {
          heading: 'اپنا اکاؤنٹ بنائیں',
          text: 'paxaver.ca (کینیڈا)، paxaver.com (ریاست ہائے متحدہ) یا paxaver.mx (میکسیکو) پر جائیں اور اپنے ای میل سے سائن اپ کریں۔ ویب پر خاندانی خدمات کے لیے کوئی چارج نہیں ہے۔',
        },
        {
          heading: 'اپنے اسکول میں شامل ہوں',
          text: 'خوش آمدید اسکرین پر «اسکول میں شامل ہوں» منتخب کریں اور اپنے اسکول کو نام یا شہر سے تلاش کریں۔ اپنا اسکول منتخب کریں، پھر «والد» کردار منتخب کریں — یہ آپ کو لنچ آرڈر کرنے اور اپنے طلبہ کا انتظام کرنے دیتا ہے۔',
        },
        {
          heading: 'اپنا طالب علم شامل کریں',
          text: 'اپنے طالب علم کا پہلا نام، خاندانی نام اور تاریخ پیدائش درج کریں۔ کلاس اور استاد اختیاری ہیں۔ آپ کی درج کردہ الرجی اور غذائی تفصیلات اسکول کی کچن کے ساتھ شیئر کی جاتی ہیں۔',
        },
        {
          heading: 'اسکول کی خدمات استعمال کرنا شروع کریں',
          text: 'جب اسکول آپ کی درخواست منظور کر دے تو آپ گرم لنچ آرڈر کر سکتے ہیں، تقریبات اور کیلنڈر دیکھ سکتے ہیں، پروگراموں اور رضاکارانہ شفٹوں کے لیے سائن اپ کر سکتے ہیں، اور خاندانی والیٹ کا انتظام کر سکتے ہیں — یا Paxaver MCP کے ذریعے اپنے AI اسسٹنٹ سے پوچھ سکتے ہیں۔',
        },
      ],
    },
    pac: {
      heading: 'Paxaver میں بطور PAC رضاکار شامل ہوں',
      summary:
        'Paxaver پر PAC رکنیت آپ کو ایک ہی اکاؤنٹ سے والدین کے مشاورتی کونسل چلانے میں مدد دیتی ہے — تقریبات، فنڈ ریزنگ، رضاکار اور اسکول کے اعلانات۔',
      steps: [
        {
          heading: 'اپنا اکاؤنٹ بنائیں',
          text: 'paxaver.ca (کینیڈا)، paxaver.com (ریاست ہائے متحدہ) یا paxaver.mx (میکسیکو) پر جائیں اور اپنے ای میل سے سائن اپ کریں۔ ویب پر خاندانی خدمات کے لیے کوئی چارج نہیں ہے۔',
        },
        {
          heading: 'اپنے اسکول میں شامل ہوں',
          text: '«اسکول میں شامل ہوں» منتخب کریں، اپنا اسکول تلاش کریں اور «PAC رکن» کردار منتخب کریں — درخواست والدین کی کمیٹی کے لیے رضاکارانہ درخواست ہے۔',
        },
        {
          heading: 'PAC منظوری کا انتظار کریں',
          text: 'آپ کی PAC رکنیت کی درخواست اس وقت تک زیر التواء رہتی ہے جب تک PAC منتظم اسے منظور نہ کر دے۔ اگر آپ PAC کا انچارج لے رہے ہیں تو آسان ترین طریقہ پچھلے PAC منتظم سے ملکیت منتقل کرنے کو کہنا ہے؛ ورنہ آپ معاون دستاویزات کے ساتھ اسکول کی ملکیت کی درخواست کر سکتے ہیں۔',
        },
        {
          heading: 'اسکول چلانے میں مدد کریں',
          text: 'منظور ہونے کے بعد آپ تقریبات اور رضاکارانہ شفٹیں بنا سکتے ہیں، فنڈ ریزنگ اور تقریب کے حصے کا انتظام کر سکتے ہیں، PAC منظوری کے لیے اعلانات تیار کر سکتے ہیں، اور اپنے کردار کی اجازت والی اسکول رپورٹس دیکھ سکتے ہیں۔',
        },
      ],
    },
  },
};

export function joinGuide(topic: PublicJoinTopic, locale: PublicLocale): JoinGuideText {
  return JOIN_GUIDES[locale][topic];
}
