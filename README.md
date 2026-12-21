# Uyda viktorina

Jamoa uchun video-viktorina sayti.

- **Ishtirokchi:** ism-familiyasini kiritib ro'yxatdan o'tadi → har bir savolning videosini ko'rib, javobni belgilaydi → yakunda *"Tabriklaymiz! Siz sovg'ali o'yinda ishtirokchiga aylandingiz!"* xabarini ko'radi.
- **Admin panel** (`/admin`):
  - 📊 **Statistika** — real vaqtda (sahifani yangilamasdan) kim qaysi savolga nima javob berganini, har bir variant bo'yicha foizlarni va so'nggi javoblar lentasini ko'rsatadi. "To'liq ekran" tugmasi bilan katta ekranga chiqariladi.
  - ❓ **Savollar** — savol qo'shish / tahrirlash / o'chirish, har bir savolga **bir nechta video** (1-video, 2-video, ... yoki YouTube havola), har bir **variantga alohida video** (🎬 tugmasi), variantlarni qo'shish-ayirish, to'g'ri javob(lar)ni belgilash, savollar tartibini o'zgartirish.
  - 📱 **QR kod** — sayt uchun doimiy QR kod (PNG/SVG yuklab olish, A4 plakat chop etish) va istalgan havola uchun qo'shimcha QR kodlar. Asosiy havola `.env` dagi `PUBLIC_URL` dan olinadi.
  - 👥 **Ishtirokchilar** — soni, qidiruv, filtr, har birining nechta savolga javob bergani. Ismni bossangiz — qaysi savolga nima javob bergani va to'g'ri javoblar ko'rinadi. ⭐ yulduzchani shu yerdan yoqish/o'chirish mumkin.
  - 🎁 **Generatsiya** — yulduzchali ishtirokchilardan tasodifiy bittasini tanlaydi. G'olib keyingi generatsiyalarda qatnashmaydi ("Qaytarish" bilan qayta qo'shish mumkin).
- Barcha savollarga javob bergan ishtirokchiga ⭐ avtomatik qo'yiladi. Chala qolganlarda nechta javob bergani ko'rinib turadi.
- Sayt telefon, planshet va kompyuterga moslashadi.

**Texnologiyalar:** Node.js (Express, Socket.IO), SQLite (better-sqlite3). Build kerak emas.

---

## Viktorina qanday ishlaydi

- **🎯 Sovg'ali o'yin** — ro'yxatdan o'tgach xodim avval to'g'ri javobli savollarga javob beradi (savollar va variantlar
  aralash tartibda), keyin viktorina boshlanadi. Admin paneldagi **🎯 Sovg'ali o'yin** bo'limida savollar qo'shiladi va
  natijalar real vaqtda ko'rinadi: kim nimani belgiladi, 3/2/1 ta to'g'ri topganlar ro'yxati — oxirgi javob soati bo'yicha
  (kim ertaroq tugatgan bo'lsa yuqorida). Tabloda ham "Sovg'ali o'yin reytingi" rejimi bor.
- **Viktorina savollari** ham har bir xodimga aralash tartibda chiqadi (1-savol "Kelajakdagi 10 yilda…" doim birinchi).
- **Toifalar** (Oddiy xodim, Lider, Rahbar) — nomi va natija matni admin paneldagi **🏷️ Toifalar** bo'limida tahrirlanadi.
- **1-savol** — "Kelajakdagi 10 yilda…": variantlar 3 ta rasm, tagida "1-xodim, 2-xodim, 3-xodim" (toifa nomi xodimga ko'rinmaydi).
  Rasmlar Savollar → 1-savol → Tahrirlash orqali yuklanadi.
- **Savollar** — bir nechta video yoki rasm. Xodimga hammasi bitta ekranda galereya bo'lib ko'rinadi, bosganda
  katta ochiladi. Har bir videoga ixtiyoriy **muqova rasmi** qo'yish mumkin (qo'yilmasa, videodan kadr olinadi).
  Variantlar toifaga biriktiriladi, toifa nomi xodimga ko'rinmaydi.
- **Taymer (Kahoot uslubi)** — savol ochilishi bilan taymer
  boshlanadi (vaqt har bir savolda sozlanadi, standart 2000 soniya, cheklov yo'q; xodimga tepada daqiqa:soniya ko'rinadi). Videolar va variantlar har bir xodimga aralash tartibda
  chiqadi: "2-video" kabi variant nomi xodim ekranidagi raqamga avtomatik moslanadi. Variantlar bir xil rangda. Javob bir marta beriladi.
- **Ball** = tezlik bali (darhol javob — 3, vaqt oxirida — 1,5; vaqt tugagach ham javob berish mumkin, lekin tezlik bali 0) + javob toifasining bali
  (Oddiy xodim 1, Lider 2, Rahbar 3 — **🏷️ Toifalar** bo'limida o'zgartiriladi). Tezlik balining eng kattasini
  `.env` dagi `TIME_POINTS_MAX` bilan o'zgartirish mumkin.
- **Natija** — xodim qaysi toifaga mos javoblarni ko'proq belgilagani sanaladi va o'sha toifaning natija matni ko'rsatiladi.
- **Admin panel** — 📊 Statistika (ko'rsatkichlar, reyting, savollar bo'yicha toifalar), 📋 Javoblar (kim qaysi savolda
  qaysi javobni, qancha vaqtda belgilagani — real vaqtda), 👥 Ishtirokchilar (ball, batafsil).
- **📺 Tablo** — katta ekranda `https://quiz.uydashop.uz/tablo` ni oching (admin login bilan). Admin paneldagi
  **Tablo** bo'limida tanlanadi: umumiy dashboard, natijalar, reyting, jonli kuzatuv (har bir xodim nimani belgilagani),
  QR kod yoki istalgan savol.

## 1. Kompyuterda (Windows) sinab ko'rish

```powershell
cd D:\new_era\victorina_web
npm install
copy .env.example .env
```

`.env` faylini ochib `ADMIN_PASSWORD` va `SESSION_SECRET` ni o'zgartiring, so'ng:

```powershell
npm start
```

- Sayt: http://127.0.0.1:3000
- Admin: http://127.0.0.1:3000/admin

## 2. GitHub'ga joylash (Windows)

1. https://github.com/new da **public** repozitoriy yarating (masalan `victorina_web`), README qo'shmang.
2. Loyihada:

```powershell
git remote add origin https://github.com/<USERNAME>/victorina_web.git
git branch -M main
git push -u origin main
```

> `.env`, `data/` (baza) va `uploads/` (videolar) GitHub'ga **yuklanmaydi** — `.gitignore` da.

## 3. Ubuntu serverga o'rnatish

Windows'dan serverga ulaning:

```powershell
ssh root@SERVER_IP
```

### 3.1. ahost'da subdomen

ahost panelida → DNS boshqaruvi → yangi **A** yozuv:
`quiz` → `SERVER_IP` (natijada `quiz.sizningdomen.uz`). DNS tarqalishi 5–30 daqiqa olishi mumkin.

### 3.2. Kerakli dasturlar

```bash
sudo apt update
sudo apt install -y nginx git build-essential python3 certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v
```

### 3.3. Kodni yuklab olish

```bash
sudo mkdir -p /var/www
cd /var/www
sudo git clone https://github.com/<USERNAME>/victorina_web.git
cd victorina_web
sudo npm ci --omit=dev
sudo cp .env.example .env
sudo nano .env
```

`.env` da kamida shularni to'ldiring:

```
ADMIN_USERNAME=admin
ADMIN_PASSWORD=kuchli_parol
SESSION_SECRET=<openssl rand -hex 32 natijasi>
```

`SESSION_SECRET` uchun: `openssl rand -hex 32`

Huquqlar:

```bash
sudo chown -R www-data:www-data /var/www/victorina_web
sudo chmod 600 /var/www/victorina_web/.env
```

### 3.4. Servis (avtomatik ishga tushish)

```bash
sudo cp deploy/victorina.service /etc/systemd/system/victorina.service
sudo systemctl daemon-reload
sudo systemctl enable --now victorina
sudo systemctl status victorina
```

Loglar: `sudo journalctl -u victorina -f`

### 3.5. Nginx + bepul SSL

```bash
sudo cp deploy/nginx-victorina.conf /etc/nginx/sites-available/victorina
sudo nano /etc/nginx/sites-available/victorina     # server_name ni subdomeningizga almashtiring
sudo ln -s /etc/nginx/sites-available/victorina /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d quiz.sizningdomen.uz       # Let's Encrypt bepul SSL, "redirect" ni tanlang
```

Firewall yoqilgan bo'lsa: `sudo ufw allow 'Nginx Full'`

Tayyor: `https://quiz.sizningdomen.uz` va `https://quiz.sizningdomen.uz/admin`.
SSL sertifikati avtomatik yangilanadi (`sudo certbot renew --dry-run` bilan tekshirish mumkin).

## 4. Kodni yangilash

```bash
cd /var/www/victorina_web
sudo -u www-data git pull
sudo -u www-data npm ci --omit=dev
sudo systemctl restart victorina
```

## 5. Zaxira nusxa

Barcha ma'lumotlar: `data/victorina.db` (baza) va `uploads/` (videolar).

```bash
sudo tar czf ~/victorina-backup-$(date +%F).tar.gz -C /var/www/victorina_web data uploads .env
```

## Eslatmalar

- Ishtirokchi brauzerida token saqlanadi — sahifa yangilansa ham qolgan joyidan davom etadi.
- Bir nechta to'g'ri javob belgilangan savolda ishtirokchi bir nechta variantni tanlay oladi.
- Ishtirokchilar to'g'ri/noto'g'ri natijani ko'rmaydi — faqat admin ko'radi.
- Savol o'chirilsa, unga berilgan javoblar ham o'chadi.
