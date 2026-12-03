import type { QuestionDimension } from "@prisma/client";
import type { SectorTemplate, TemplateQuestion } from "./types.js";

/**
 * Yöneticinin personel hakkında doldurduğu kontrol listesi formları.
 *
 * Kaynak: CNC Operatörü Yetkinlik Değerlendirme Formu ve Etik ve Disiplin
 * Değerlendirme Formu (Excel). Madde metinleri formlarla aynıdır.
 * Performans döneminde (ReviewCycle) kullanılır; değerlendiren, kişinin yöneticisidir.
 */

/** Sihirbaz bu etiketle formu tanır ve yalnız yöneticiyi değerlendirici önerir. */
export const MANAGER_FORM_TAG = "yonetici-formu";

// Seçenek anahtarları tek harf: jsonb anahtarları uzunluğa göre sıralar, "Kısmen" sona düşmesin
const OK_KISMEN_NOK = {
  options: { A: "OK", B: "Kısmen", C: "NOK" },
  scoring: { key: { A: 2, B: 1, C: 0 } },
};
const OK_NOK = {
  options: { A: "OK", B: "NOK" },
  scoring: { key: { A: 1, B: 0 } },
};

const key = (n: number) => String(n).padStart(2, "0");

/** Formun sonundaki karar kutusu: puana girmez, raporda ayrıca gösterilir. */
function outcomeQuestion(n: number, text: string): TemplateQuestion {
  return {
    key: key(n),
    text,
    subText: "Değerlendirme notunuzu açıklama alanına yazabilirsiniz.",
    dimension: "DOMAIN_ALIGNMENT",
    type: "MULTIPLE_CHOICE",
    phase: "CLOSING",
    options: { A: "Yetkin", B: "Gelişim gerekli", C: "Tekrar değerlendirme" },
    tags: ["puansiz"],
  };
}

/** Boyut ağırlıkları madde sayısıyla orantılı: genel puan maddelerin düz ortalamasına denk gelir. */
function proportionalWeights(questions: TemplateQuestion[]): SectorTemplate["weights"] {
  const scored = questions.filter((q) => q.scoring);
  const share = (d: QuestionDimension) =>
    Math.round((scored.filter((q) => q.dimension === d).length / scored.length) * 100);
  const weights = {
    weightLogical: share("LOGICAL_ALGORITHMIC"),
    weightLeadership: share("LEADERSHIP"),
    weightSocial: share("SOCIAL_INTELLIGENCE"),
    weightGrowth: share("GROWTH_POTENTIAL"),
    weightDomain: 0,
  };
  // Yuvarlama farkı alan uyumuna yazılır; toplam her zaman 100
  weights.weightDomain =
    100 - weights.weightLogical - weights.weightLeadership - weights.weightSocial - weights.weightGrowth;
  return weights;
}

// ─── CNC operatörü yetkinlik formları ───────────────

const LIDERLIK = "Liderlik ve Ekip Yönetimi";
const PROBLEM = "Problem Çözme, Hata ve Proses Analizi";

function competencyForm(params: {
  slug: string;
  name: string;
  description: string;
  items: string[];
  /** Eğitim Matrisi: eğitim adı → o eğitimin kapsadığı madde numaraları */
  trainings: Record<string, number[]>;
  /** Madde numarası → alt seviye (Seviye 1-2 formunda) */
  levelOf?: (n: number) => number;
}): SectorTemplate {
  const trainingOf = new Map(
    Object.entries(params.trainings).flatMap(([name, nums]) => nums.map((n) => [n, name] as const)),
  );
  const questions = params.items.map((text, i): TemplateQuestion => {
    const n = i + 1;
    const training = trainingOf.get(n);
    const level = params.levelOf?.(n);
    return {
      key: key(n),
      text,
      ...(level && { subText: `Seviye ${level}` }),
      dimension: training === LIDERLIK ? "LEADERSHIP" : training === PROBLEM ? "LOGICAL_ALGORITHMIC" : "DOMAIN_ALIGNMENT",
      type: "MULTIPLE_CHOICE",
      phase: "CORE",
      ...OK_KISMEN_NOK,
      tags: training ? [`egitim:${training}`] : [],
    };
  });
  questions.push(outcomeQuestion(questions.length + 1, "Seviye değerlendirme sonucu"));
  return {
    slug: params.slug,
    name: params.name,
    description: params.description,
    weights: proportionalWeights(questions),
    commonTags: [MANAGER_FORM_TAG, "rol:cnc"],
    questions,
  };
}

const CNC_SEVIYE_1_2 = competencyForm({
  slug: "form-cnc-seviye-1-2",
  name: "CNC Operatörü Yetkinlik Formu · Seviye 1-2",
  description:
    "Gözetimli / yarı bağımsız operatör. Yönetici doldurur: 22 madde OK / Kısmen / NOK, madde başına açıklama ve seviye sonucu. Eğitim ihtiyacı sonuçtan çıkar.",
  levelOf: (n) => (n <= 12 ? 1 : 2),
  items: [
    "İş güvenliği kurallarına uygun çalışır.",
    "Tezgâhı talimata göre açıp kapatır.",
    "Parça bağlama ve sökme işlemini tarif edildiği şekilde yapar.",
    "Ölçme aletlerini temel seviyede kullanır (kumpas, mikrometre).",
    "Teknik resmi temel ölçüler ve toleranslar seviyesinde okur.",
    "Programa müdahale etmeden çalışır.",
    "Küçük offset değişikliklerini amir gözetiminde ve tarif edildiği şekilde yapar.",
    "Takımları ölçtürür ve tarif edildiği şekilde bağlar.",
    "Ayna ayaklarını ayarlama ve fikstürü tablaya yerleştirme gibi operasyonları gözetim dahilinde veya yetkinliği ölçüsünde yapar.",
    "Çalıştığı tezgâhın panelini ve donanımlarını tanır.",
    "İlgili takımları tool listesine yerleştirir; kesici takım, takım açıları ve radyüsler hakkında amirine danışır.",
    "Setup checklist adımlarına dikkat eder ve uyar.",
    "Tezgâhta work sıfırı alır ve kapsamındaki işlemleri gerektiğinde danışarak yapar.",
    "Yarı gözetimli ve amir kontrollü şekilde kesici takım, tutucu, kater ve adaptörleri temel düzeyde tanır; tezgâha güvenli şekilde bağlar.",
    "Tornalanacak uygun ayağı veya kullanılacak fikstürü danışarak seçer.",
    "Basit program düzeltmelerini yapar (offset, diş ve delik boyu vb.).",
    "Parçayı teknik resme göre ölçer ve sonucu kontrol eder.",
    "Takım aşınmasını fark ederek amirine bildirir; tezgâh sesindeki değişikliği veya anormalliği tespit eder.",
    "Hidrolik ve kızak yağı gibi tezgâh özelliklerine hâkimdir; temel bakım kontrollerini yapar.",
    "Sık kullanılan takım ve insertleri tanır ve açıklar.",
    "Basit ayakları tornalar; fikstür veya iş parçası bağlarken komparatör saati ya da uygun ölçüm aletiyle salgı ve düzlük gibi kontrolleri yapar.",
    "Takımın çalışabilirliğini manuel olarak veya programdaki Distance to Go verisi üzerinden kontrol eder.",
  ],
  trainings: {
    "İş Sağlığı ve Güvenliği": [1],
    "Tezgâh Tanıma, Kullanım ve Temel Bakım": [2, 10, 19],
    "Parça Bağlama, Ayna Ayağı ve Fikstür": [3, 9, 15, 21],
    "Ölçme ve Kontrol (Kumpas, Mikrometre, Komparatör, CMM)": [4, 17],
    "Teknik Resim Okuma": [5],
    "CNC Program ve Offset": [6, 7, 16],
    "Takım ve Insert Bilgisi": [8, 11, 14, 18, 20, 22],
    "Work Sıfırı ve Setup": [12, 13],
  },
});

const CNC_SEVIYE_3 = competencyForm({
  slug: "form-cnc-seviye-3",
  name: "CNC Operatörü Yetkinlik Formu · Seviye 3",
  description:
    "Bağımsız operatör. Yönetici doldurur: 12 madde OK / Kısmen / NOK, madde başına açıklama ve seviye sonucu. Eğitim ihtiyacı sonuçtan çıkar.",
  items: [
    "Yeni iş için setup işlemlerini yapar.",
    "Uygun takım ve inserti seçer; kesici takım, tutucu, aparat, malafa, adaptör ve ilgili elemanları tanır.",
    "Uyuşmazlık durumunda CAM departmanına veya amirine danışır.",
    "Kesme parametrelerini doğru ayarlar; küçük değişiklik ve optimizasyonlar yapar.",
    "Kapsamlı teknik resim okur.",
    "Basit ve orta seviyedeki iş parçaları için program yazar; mevcut programı düzenler.",
    "Kompleks ayna ayaklarını tornalar - kalıp işler.",
    "CMM rapor çıktısını yorumlar; program veya offset üzerinden ilgili düzeltmeyi yapar.",
    "Hatalı parçayı analiz eder ve ilgili rework işlemini gerçekleştirir.",
    "Tezgâhının divizör ve punta gibi fonksiyonlarına hâkimdir; gözetimsiz ayar yaparak parça işler.",
    "Tezgâhında oluşan küçük arızaları bildirir ve yetkisi dâhilinde giderir.",
    "Yeni başlayan veya yanında bulunan personele eğitim verir.",
  ],
  // 3. madde kaynak formdaki Eğitim Matrisi'nde hiçbir eğitime bağlı değil
  trainings: {
    "Parça Bağlama, Ayna Ayağı ve Fikstür": [7],
    "Ölçme ve Kontrol (Kumpas, Mikrometre, Komparatör, CMM)": [8],
    "Teknik Resim Okuma": [5],
    "CNC Program ve Offset": [6],
    "Takım ve Insert Bilgisi": [2],
    "Work Sıfırı ve Setup": [1],
    "Kesme Parametreleri ve Optimizasyon": [4],
    [PROBLEM]: [9],
    "Tezgâh İleri Fonksiyonlar ve Arıza Bildirimi": [10, 11],
    [LIDERLIK]: [12],
  },
});

const CNC_SEVIYE_4 = competencyForm({
  slug: "form-cnc-seviye-4",
  name: "CNC Operatörü Yetkinlik Formu · Seviye 4",
  description:
    "İleri seviye / lider operatör. Yönetici doldurur: 12 madde OK / Kısmen / NOK, madde başına açıklama ve seviye sonucu. Eğitim ihtiyacı sonuçtan çıkar.",
  items: [
    "Karmaşık parçalar için işleme stratejisini belirler.",
    "Uygun tezgâhı ve bağlama yöntemini seçer.",
    "İleri seviyede CNC programı yazar; CAM departmanına işleme stratejisi ve fikirleri sunar.",
    "Parametre optimizasyonu yapar.",
    "Proses kaynaklı hataların kök nedenini tespit eder.",
    "Takım ömrünü ve proses performansını analiz eder; iyileştirme yapar.",
    "Fikstür ve özel aparat tasarımına katkı sağlar.",
    "Üretim planına uygun iş dağılımı yapar.",
    "Paslanmaz çelik, ıslah çeliği vb. malzemelerin özelliklerini ve işlenebilirliklerini bilir.",
    "Personel idare edebilme yeteneğine sahiptir.",
    "Tecrübe ve bilgisine dayanarak kesme hızı, devir ve ilerleme parametrelerini nokta atışı düzenler; ilgili kişiler arasında bilgi akışını sağlar.",
    "CMM cihazıyla temel ölçümleri yapabilir.",
  ],
  trainings: {
    "Parça Bağlama, Ayna Ayağı ve Fikstür": [7],
    "Ölçme ve Kontrol (Kumpas, Mikrometre, Komparatör, CMM)": [12],
    "CNC Program ve Offset": [3],
    "Kesme Parametreleri ve Optimizasyon": [4, 11],
    [PROBLEM]: [5, 6],
    "İşleme Planlama ve Strateji": [1, 2, 8],
    "Malzeme Bilgisi ve İşlenebilirlik": [9],
    [LIDERLIK]: [10],
  },
});

// ─── Etik ve disiplin formu ─────────────────────────

const ETIK_MADDELERI: Array<[title: string, detail: string, dimension: QuestionDimension]> = [
  ["İşe devamlılık ve mesai uyumu", "Belirlenen çalışma günlerinde işine devam eder; işe zamanında gelir, mesai ve mola sürelerine uyar; devamsızlık veya gecikme durumunu amirine bildirir.", "DOMAIN_ALIGNMENT"],
  ["Görev ve sorumluluk bilinci", "Verilen görevleri dikkatli, özenli ve zamanında yerine getirir.", "DOMAIN_ALIGNMENT"],
  ["Amir ve amir yardımcısına saygı", "Saygılı ve ölçülü davranır; görüş, öneri ve itirazlarını uygun bir dille ifade eder.", "SOCIAL_INTELLIGENCE"],
  ["Talimatlara uyum", "İşle ilgili talimatlara uyar; anlamadığı veya yerine getirmekte zorlandığı konuları amirine bildirir.", "DOMAIN_ALIGNMENT"],
  ["İş arkadaşlarına saygı", "Çalışma arkadaşlarına nazik ve anlayışlı davranır; kırıcı veya dışlayıcı davranışlardan kaçınır.", "SOCIAL_INTELLIGENCE"],
  ["İletişim ve iş birliği", "Yapıcı iletişim kurar ve ekip çalışmasına destek olur.", "SOCIAL_INTELLIGENCE"],
  ["İşi öğrenmeye hevesli olmak", "Verilen görevleri ve işin nasıl yapıldığını öğrenmek için istekli davranır.", "GROWTH_POTENTIAL"],
  ["Soru sormaktan çekinmemek", "Bilmediği veya anlamadığı konuları sorar; işi doğru öğrenmek için destek ister.", "GROWTH_POTENTIAL"],
  ["Öğretilenleri uygulamak", "Kendisine gösterilenleri dikkatle dinler ve öğrendiklerini işine yansıtır.", "GROWTH_POTENTIAL"],
  ["Kendini geliştirmeye açık olmak ve mesleğini benimsemek", "Hatalarından ders çıkarır; CNC operatörü mesleğini benimser, bilgi ve becerilerini geliştirmeye gayret eder.", "GROWTH_POTENTIAL"],
  ["Dürüstlük ve güvenilirlik", "İşle ilgili konularda doğru bilgi verir; kayıt ve beyanlarda gerçeğe aykırı davranışlardan kaçınır.", "DOMAIN_ALIGNMENT"],
  ["İş yeri düzeni ve malzeme kullanımı", "Çalışma alanını düzenli tutar; ortak alanları ve iş yeri araç-gereçlerini özenli kullanır.", "DOMAIN_ALIGNMENT"],
  ["İş zamanının verimli kullanılması", "Mesai içinde görevlerine odaklanır; telefon ve internet kullanımında iş akışını aksatmaz.", "DOMAIN_ALIGNMENT"],
  ["Hata ve sorunların bildirilmesi", "İş sırasında oluşan hata veya aksaklıkları zamanında amirine bildirir.", "DOMAIN_ALIGNMENT"],
  ["Geri bildirime açıklık", "Değerlendirme ve geri bildirimleri dinler; gerekli düzeltmeler için çaba gösterir.", "GROWTH_POTENTIAL"],
];

const etikQuestions: TemplateQuestion[] = [
  ...ETIK_MADDELERI.map(
    ([text, subText, dimension], i): TemplateQuestion => ({
      key: key(i + 1),
      text,
      subText,
      dimension,
      type: "MULTIPLE_CHOICE",
      phase: "CORE",
      ...OK_NOK,
      tags: [],
    }),
  ),
  outcomeQuestion(ETIK_MADDELERI.length + 1, "Değerlendirme sonucu"),
];

const ETIK_DISIPLIN: SectorTemplate = {
  slug: "form-etik-disiplin",
  name: "Etik ve Disiplin Değerlendirme Formu",
  description: "Yönetici doldurur: 15 madde OK / NOK, madde başına açıklama ve değerlendirme sonucu.",
  weights: proportionalWeights(etikQuestions),
  commonTags: [MANAGER_FORM_TAG, "konu:etik-disiplin"],
  questions: etikQuestions,
};

export const MANAGER_FORM_TEMPLATES: SectorTemplate[] = [
  CNC_SEVIYE_1_2,
  CNC_SEVIYE_3,
  CNC_SEVIYE_4,
  ETIK_DISIPLIN,
];
