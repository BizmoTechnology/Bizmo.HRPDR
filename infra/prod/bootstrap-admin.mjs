// Bizmo.Atlas üretim: ilk kurum ve ilk SUPER_ADMIN (deploy.sh çalıştırır). Örnek/sentetik veri YÜKLENMEZ
// (prisma/seed.ts üretimde çalıştırılmaz: parolaları depoda açıktır ve örnek personel/değerlendirme içerir).
// Atlas imajında /app/server içinden çalışır (@prisma/client ve bcryptjs imajdaki bağımlılıklardan çözülür).
// Ortam: DATABASE_URL, ATLAS_ORG_NAME, ATLAS_ADMIN_EMAIL, ATLAS_ADMIN_NAME, ATLAS_ADMIN_PASSWORD
// İdempotent: veritabanında herhangi bir kullanıcı varsa hiçbir şeye dokunmaz (parola sıfırlamaz).
// Kurum slug'ı "default" = BIZMO_ID_ORG_SLUG. Çıktının son satırı JSON özet (parola içermez).
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const need = (k, min = 1) => {
  const v = (process.env[k] ?? '').trim();
  if (v.length < min) throw new Error(`${k} yok ya da kısa`);
  return v;
};

const prisma = new PrismaClient();
try {
  const users = await prisma.user.count();
  if (users > 0) {
    console.log(JSON.stringify({ ilk_yonetici: 'atlandı (kullanıcı var)', kullanici: users }));
  } else {
    const email = need('ATLAS_ADMIN_EMAIL').toLowerCase();
    const password = need('ATLAS_ADMIN_PASSWORD', 16);
    const org = await prisma.organization.upsert({
      where: { slug: 'default' },
      create: { name: process.env.ATLAS_ORG_NAME?.trim() || 'Bizmo', slug: 'default', timezone: 'Europe/Istanbul' },
      update: {},
    });
    await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(password, 12),
        name: process.env.ATLAS_ADMIN_NAME?.trim() || 'Atlas Yöneticisi',
        role: 'SUPER_ADMIN',
        organizationId: org.id,
      },
    });
    console.log(JSON.stringify({ ilk_yonetici: 'oluşturuldu', eposta: email, kurum: org.name, rol: 'SUPER_ADMIN' }));
  }
} finally {
  await prisma.$disconnect();
}
