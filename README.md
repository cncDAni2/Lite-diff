# LiteDiff

<img src="litediff/web/litediff.png" width="96" align="right" alt="LiteDiff ikon">

Könnyű, VS Code-szerű git diffnéző Windowsra.

**Az ötlet:** Manapság a fejlesztés egyre inkább MI-vel történik: promptokkal vagy MI-asszisztenssel. A kódot egy ügynök írja, parancssorból és szkriptekkel dolgozik, így fejlesztőkörnyezetre legtöbbször nincs szükség. Ami viszont kell, az a kód átnézése. Erre való ez az eszköz: nézd át a változásaidat két oszlopban vagy egy oszlopban, javítsd ki az apróbb hibákat – a többit intézi az MI. Utána jöhet a commit és a push!

Python, [pywebview](https://pywebview.flowrl.com/) (WebView2) és a [Monaco Editor](https://microsoft.github.io/monaco-editor/) (a VS Code szerkesztője) alapokon. Nagyjából 220 MB memóriát használ.

## Mit tud?

- **Több repó** egy ablakban, a sorrendjük húzással állítható; repónként és egyszerre is összecsukhatók
- **Változott fájlok kibontott fában**, emojis állapotjelzéssel: ➕ új, ✏️ módosított, 🗑️ törölt, ➡️ átnevezett, ⚠️ ütközés
- **Két oszlopos diff** szintaxisszínezéssel, ugrás a változások között (F7 / Shift+F7), egyoszlopos mód
- **Szerkesztés és mentés** közvetlenül a diffben (Ctrl+S), automatikus frissítés, ha a fájlok változnak
- **Gyors ágváltás** kereshető áglistából
- **Commit-történet** repónként: az ág saját commitjai kiemelve, az alapágról jövők szürkén, a pusholatlanok jelölve; egy commitot lenyitva látszanak a fájljai és a diffjeik
- **Pull request nézet**: minden, amit az ágad a leágazás óta megváltoztatott (commitolt és commitolatlan), egyetlen listában. Az alapágat magától felismeri (VS Code-beállítás → reflog → legközelebbi ág), vagy kézzel választható
- **Minden fájl nézet**: a nem módosított fájlok is látszanak, halványabban
- **Fájl- és szövegkeresés** a repó jobbklikk-menüjéből, vagy gyorsgombbal minden repóban (Ctrl+Shift+R, illetve Ctrl+Shift+F). A fájlkereső névtöredékekből is talál: `EnAt` → `enemy_attack.gd`. Minden repóban keresve a kiválasztott repó találatai állnak elöl, egy vonal fölött. A szövegkeresésből a `.gitignore` szerint kihagyott fájlok és a szemét mappák (`node_modules`, `.venv` stb.) kimaradnak
- **Többes kijelölés**: Shift+ és Ctrl+kattintás, a jobbklikk-műveletek az összes kijelölt fájlra vonatkoznak
- **Jobbklikk-műveletek**: fájl visszaállítása, átnevezése (F2), teljes útvonal másolása, commit, commit és push, push, a pull request és a minden fájl nézet kapcsolása
- **Markdown-előnézet**: `.md` fájloknál az "Előnézeti mód" gombbal formázott nézet (képekkel, linkekkel), a két oldal és a kód görgetése soronként együtt mozog
- **Képnézet**: változott képeknél az előző és a jelenlegi kép egymás mellett; kattintásra eredeti méret a kattintott pont körül, húzással görgethető, egy gombbal megnyitható a Windows képnézegetőjében
- **Megnyitás parancssorból**: `LiteDiff.exe "<fájl>:<sor>"` – így egy MI-asszisztens (pl. Laura) `fájl:sor` hivatkozásai közvetlenül a LiteDiffben nyílnak meg, a sor kiemelésével. Ha a LiteDiff már fut, a meglévő ablak nyitja meg a fájlt

## Indítás

Töltsd le a `LiteDiff.exe`-t a kiadások (Releases) közül: egyetlen, kb. 15 MB-os fájl, telepíteni nem kell. Windows 10/11 kell hozzá, a szükséges WebView2 futtatókörnyezet ezekben már benne van. Indítás után a ＋ gombbal adj hozzá egy repómappát; ha a mappa maga nem repó, az almappáiban lévő repók kerülnek be.

Forrásból:

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\pythonw.exe LiteDiff.pyw
```

### Megnyitás parancssorból

```powershell
LiteDiff.exe "C:\munka\projekt\app.py:42"
LiteDiff.exe "C:\munka\projekt\app.py" --sor 42
.venv\Scripts\pythonw.exe LiteDiff.pyw "C:\munka\projekt\app.py:42"
```

Elfogadott alakok: `<fájl>`, `<fájl>:<sor>`, `<fájl>:<sor>:<oszlop>`, `<fájl>:<sor>-<sor>` (sortartomány), valamint `--sor N` (vagy `--line N`). A relatív útvonal az indítás mappájához képest értendő. Ha a fájl egy git repóban változott, a szokásos összehasonlító nézet nyílik meg; ha a repó nincs a listában, csak erre a munkamenetre kerül be (*ideiglenes*). Változás nélküli vagy repón kívüli fájl egy oszlopban nyílik meg. A LiteDiff egyszerre egy példányban fut: az újabb indítás átadja a fájlt a futó ablaknak, és kilép.

Részletes leírás: [docs/LEIRAS.md](docs/LEIRAS.md)

## Licenc

A LiteDiff MIT licencű (lásd [LICENSE](LICENSE)). A programmal együtt terjesztett külső könyvtárak (Monaco Editor, marked, DOMPurify, fzf-for-js, valamint az EXE-be csomagolt Python és Python-csomagok) a saját licencük alatt állnak, a listájuk és a licencszövegük: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). A lista frissítése: `.venv\Scripts\python.exe tools\third_party_notices.py`.
