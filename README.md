# KobiTools

KobiTools; yonetici (Admin) ve kullanici (User) masaustu istemcileri ile yerel API sunucusundan olusan kurumsal bilgi panelidir.

## Bilesenler

| Klasor | Aciklama |
|--------|----------|
| `desktop/` | Electron + React (Admin / User), birlesik NSIS kurulum betigi |
| `server/` | Node.js API + Socket.IO, `kobisave` ile kalici veri |
| `desktop-win7-user/` | Windows 7 uyumlu kullanici istemcisi |
| `desktop-win7-admin/` | Windows 7 uyumlu yonetici istemcisi |

## Gelistirme

```bash
# API
cd server
npm install
npm run dev

# Admin + User (ayri terminal)
cd desktop
npm install
npm run dev:desktop:full
```

Varsayilan API: `http://localhost:4000`

## Kurulum paketi (Windows)

```bash
cd desktop
npm install
npm run dist:combined-setup
```

Cikti (varsayilan): `D:\kobitools-build\KobiTools-Setup-<surum>.exe`

NSIS gerekir. Surum `desktop/package.json` icindeki `version` alanindan okunur.

## Surum

Guncel surum: **1.4.9** (`desktop/package.json`).
