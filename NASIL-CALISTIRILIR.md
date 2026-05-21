# Nasıl çalıştırılır? (Sphere / UO mantığı)

Projede **üç ayrı program** var; hepsi farklı iş yapar. Karışıklık genelde **yanlış EXE’ye bakmak** veya **sunucuyu hiç açmamaktan** olur.

| Program | Ne işe yarar? | Nerede? |
|--------|----------------|---------|
| **KobiServer.exe** | Oyunlardaki **sphere.exe** gibi: API + veri + Socket. **Önce bunu çalıştır.** | `server\dist\KobiServer.exe` (aşağıda nasıl üretilir) |
| **KobiTools-Admin.exe** | Yönetim paneli (sekme arayüzü) | `desktop\dist\admin\win-unpacked\` |
| **KobiTools-User.exe** | Kullanıcı ekranı | `desktop\dist\user\win-unpacked\` |

**Admin içinde User önizlemesi:** `KobiTools-Admin.exe` açılınca **ayni uygulama** yan tarafta ikinci pencerede kullanıcı ekranını gösterir (`User.exe` çalıştırmaz; canlı veri aynı sunucudan gelir).

**Sıra:** 1) KobiServer çalışsın → 2) Admin veya User EXE’yi aç.

---

## 1) Sunucuyu .exe yapmak (Sphere tarzı)

Geliştirici makinede **bir kez** derle:

```text
cd MercanYazılım\server
npm run build:exe
```

Çıktı: **`server\dist\KobiServer.exe`** (~40 MB, Node gömülü).

### Sunucuyu başlatma (oyuncu / ofis PC)

- **Çift tık:** `server\start-kobi-server.bat`  
  - `KobiServer.exe` varsa onu açar; yoksa geçici olarak `npm run dev` dener.
- Pencereyi **kapatırsan sunucu durur** (Sphere ile aynı mantık).

### Verilerin kaydı (`kobisave`)

Sunucu, **EXE’nin bulunduğu klasörde** `kobisave\data.json` dosyasına firma, duyuru, araç, genel ayarlar, döviz çifti ayarları ve son kur verisini yazar. Sunucuyu kapatıp açınca bu dosyadan yüklenir.  
`npm run dev` ile çalıştırıyorsan kayıt **`server` klasörünün altında** `kobisave\data.json` olur. Yedek almak için bu klasörü kopyalaman yeterli.

Varsayılan adres: **http://localhost:4000**  
Kontrol: tarayıcıda **http://localhost:4000/public/companies** → JSON gelmeli.

### Port meşgulse

Başka bir Node hâlâ 4000’i kullanıyorsa sunucu açılmaz veya yanlış sürece bağlanırsın. **Görev Yöneticisi** → `node.exe` / eski `KobiServer` kapat, tekrar dene.

İstersen farklı port (cmd):

```text
set PORT=4010
dist\KobiServer.exe
```

O zaman istemcilerde `kobi-config.json` içindeki `apiUrl` de **4010** ile aynı olmalı.

---

## 2) “.exe açıyorum ama değişiklik yok” — neden?

- **KobiServer.exe** ve **KobiTools-*.exe** dosyaları **kendiliğinden güncellenmez.**  
  Kod değiştiyse:
  - Sunucu için: `server` klasöründe tekrar **`npm run build:exe`**
  - Admin/User için: `desktop` klasöründe **`npm run dist:dir:admin`** ve/veya **`npm run dist:dir:user`**
- Eski klasördeki EXE’ye çift tıklıyorsan yine **eski** arayüzü görürsün. Yeni çıktı:
  - `desktop\dist\admin\win-unpacked\KobiTools-Admin.exe`
  - `desktop\dist\user\win-unpacked\KobiTools-User.exe`

Tarayıcıda anlık denemek için (EXE derlemeden):

```text
cd desktop
npm run dev:web:user
```

→ **http://localhost:5173**

---

## 3) Bilgisayar kapanınca çalışır mı?

**Hayır.** PC kapalıyken hiçbir şey çalışmaz.

- Sunucu bilgisayarı **açık** ve **KobiServer** (veya `npm run dev`) **çalışıyor** olmalı.
- Otomatik istiyorsan: **Görev Zamanlayıcı** veya **Başlangıç** klasörüne `start-kobi-server.bat` kısayolu (kullanıcı oturumunda).

---

## 4) Tray ikon

Tray ikonu **sadece paketlenmiş** `KobiTools-User.exe` / Admin içinde güncellenir → yine **`npm run dist:dir:user`** gerekir. İsteğe bağlı: EXE ile aynı klasöre **`tray-icon.png`**.

---

## Özet akış

1. `server` → `npm run build:exe` (bir kez, kod değişince tekrar)  
2. `start-kobi-server.bat` veya `dist\KobiServer.exe` ile sunucuyu aç  
3. `desktop` → `npm run dist:dir:admin` / `dist:dir:user` (arayüz değiştiyse)  
4. Yeni `win-unpacked` içindeki EXE’leri kullan  
5. İstemcide `kobi-config.json` → `apiUrl` sunucunun adresi (aynı PC ise `http://127.0.0.1:4000` veya LAN IP)
