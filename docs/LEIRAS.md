# LiteDiff – részletes leírás

Könnyű, VS Code-szerű git diffnéző Windowsra, több repóhoz egyszerre. Python + pywebview (WebView2) + Monaco Editor (a VS Code szerkesztőkomponense). Kb. 220 MB privát memória.

## Indítás

- `LiteDiff.exe` (lásd lent: EXE készítése), vagy forrásból: `<Python 3.12>\pythonw.exe LiteDiff.pyw`
- Hibakereséshez (fejlesztői eszközökkel): `.venv\Scripts\python.exe LiteDiff.pyw --debug`
- A `LiteDiff.pyw` az alap Python 3.12 `pythonw.exe`-jével fut, és a `.venv\Lib\site-packages` csomagjait tölti be, így nem indul külön venv-indító folyamat.

### Megnyitás parancssorból (`fájl:sor` hivatkozások)

- Szintaxis: `LiteDiff.exe "<fájl>" [--sor N]`, vagy egyetlen argumentumként `"<fájl>:<sor>"`; forrásból ugyanígy: `pythonw.exe LiteDiff.pyw "<fájl>:<sor>"`.
- Elfogadott alakok: `<fájl>`, `<fájl>:<sor>`, `<fájl>:<sor>:<oszlop>` (az oszlop kimarad), `<fájl>:<sor>-<sor>` (a tartomány minden sora kiemelve), `--sor N`, `--sor=N`, `--line N`. A `--sor` felülírja a `fájl:sor` alakból vett sort. A Windows meghajtóbetűje nem számít sorszámnak (`C:\a\b.py:42` → `C:\a\b.py`, 42. sor); ha a teljes argumentum egy létező fájl neve, nem vágódik le belőle semmi. A relatív útvonal az indítás munkamappájához képest értendő. Az ismeretlen kapcsolók (pl. `--debug`) kimaradnak.
- **Repó felderítése:** `git -C <a fájl mappája> rev-parse --show-toplevel --show-prefix` (`gitops.locate`). A repón belüli útvonalat a változáslistával kis- és nagybetűtől függetlenül veti össze.
  - Ha a fájl változott: a szokásos diffnézet nyílik meg, mintha a fájlra kattintottál volna (a fában is kijelölve, a mappái kinyitva; pull request nézetben az alapághoz képest).
  - Ha a repó nincs a listában, **ideiglenes repóként** kerül be: a neve mellett `ideiglenes` felirat, a figyelő ugyanúgy frissíti, de a beállításfájlba nem kerül, és a háttérbeli `fetch` sem nyúl hozzá. A repó jobbklikk-menüjében a „📌 Megtartás a repólistában” menti el; a ✕ megerősítés nélkül veszi le. A ＋ gombbal hozzáadva is mentett repó lesz belőle.
  - Ha a fájlon nincs változás (és a minden fájl nézetben a nem módosított fájloknál is): **egy oszlopban** nyílik meg, a fejlécben „(nincs változás)”; a ⇆ gomb ilyenkor tiltott. Szerkeszthető és menthető (Ctrl+S); ha közben megváltozik, magától diffnézetre vált.
  - Ha nincs git repóban: egy oszlopban, a fejlécben a mappa és „(nincs git repóban)”; szerkeszthető, menthető, a külső módosítást ugyanúgy figyeli.
  - Nem létező fájlnál hibaüzenet.
- **Sorra ugrás:** a megadott sor (tartomány) középre görgetve, a kurzor oda kerül, a sor sárgásan kiemelve (a görgetősávon is). A kiemelés a következő fájl megnyitásáig vagy a tartalom külső frissüléséig marad.
- **Egy példány:** az első LiteDiff létrehozza a `\\.\pipe\LiteDiff-<felhasználó>-<session>` named pipe-ot (`FILE_FLAG_FIRST_PIPE_INSTANCE`, így két egyszerre induló folyamat közül pontosan egy lesz az elsődleges). Az újabb indítás JSON-üzenetben átadja neki a kérést (fájl nélkül is: ekkor csak az ablak jön előre), és kilép. A futó példány visszaállítja a lekicsinyített ablakot, előtérbe hozza (ha a Windows nem engedi, a tálcán villog), és megnyitja a fájlt. Ha a felület még töltődik, a kérés sorba áll, és a betöltés végén nyílik meg (több ilyen kérésből a legutolsó).
- **Frissítéssel együtt:** a frissítés után induló új példány (`--wait-pid`) előbb megvárja a régi kilépését, és a régi példánynak semmit sem ad át; ha a pipe még foglalt, a háttérben 2 mp-enként újra megpróbálja átvenni.
- Ha egy régebbi (0.5-ös vagy korábbi, az egy példányt még nem ismerő) LiteDiff fut, az új példány külön ablakot nyit, de a pywebview rögzített helyi portja (42001) miatt a régi felülete töltődik be benne; ilyenkor előbb a régit kell bezárni.

## Funkciók

### Változások (bal felső blokk)
- Repók listája: a ＋ gombbal mappa adható hozzá; ha a mappa nem repó, az almappáiban lévő repók kerülnek be. Sorrend: a repó sorát húzva. Eltávolítás: ✕ (a mappához nem nyúl).
- Minden repó alatt a commitolatlan változások mappafában, alapból kibontva, az egygyermekes mappák összevonva. Jelölések: ➕ új, ✏️ módosított, 🗑️ törölt, ➡️ átnevezett, ⚠️ ütközés. A staged és unstaged változások együtt látszanak, a `HEAD`-hez képest.
- A repó sorára kattintás összecsuk/kinyit, és a Commitok blokk erre a repóra vált. A repó sorának `⇕` gombja (az ✕ előtt) a repót minden mappájával együtt összecsukja, illetve kibontja; a fejléc `⇕` gombja ugyanezt teszi az összes repóval.
- **Ágváltó:** a `⎇ ág` feliratra kattintva lista a helyi és távoli ágakkal, gépeléssel szűrhető, Enterrel vagy kattintással vált (`git switch`, távoli ágnál `--track`). Ha a változások miatt nem lehet váltani, a git hibaüzenetét mutatja.
- **Pull request nézet:** a repó jobbklikk-menüjéből kapcsolható be és ki. Ilyenkor a repó fájllistája mindent mutat, amiben az ág a leágazási pont óta eltér (`git diff <merge-base>` + nem követett fájlok), a commitolatlanokkal együtt. Bekapcsolt állapotban a repó neve előtt kék `⇄` jelzi, és ugyanott választható alapág. A jobbklikk-menüben a bekapcsolt nézet kikapcsoló pontja a nézet ikonjával, vastag kék betűvel látszik (a Minden fájl nézetnél is).
- **Minden fájl nézet:** a repó jobbklikk-menüjéből kapcsolható be és ki (a repó neve előtt `▤` jelzi). A követett, nem módosított fájlok is látszanak halványabban, jelölő nélkül; a változás nélküli mappák alapból zárva vannak.
- **Repó jobbklikk:** +/− sorok (commitolatlan), lemaradás a távolihoz képest, „Commit…” (üzenetablak: *Commit* vagy *Push* = commit + push; Ctrl+Enter = Commit), és ha van pusholatlan commit vagy nincs upstream, „Push (N commit)”.
- **Szövegkeresés:** a repó jobbklikk-menüjében „🔍 Szöveg keresése” (csak az a repó), vagy Ctrl+Shift+F (minden repó). Szó szerint keres (nem reguláris kifejezés), alapból a kis- és nagybetűt nem különbözteti meg (ékezetes betűknél sem); az `Aa` gomb kapcsolja át. A találatok fájlonként csoportosítva jelennek meg; kattintásra vagy Enterre a fájl a találat soránál nyílik meg. A legutóbbi keresőszó megmarad a következő megnyitásig. Minden repóban keresve a Commitok blokkban kiválasztott repó első 20 találata kerül előre, alattuk egy vonal után jön a többi (előbb a kiválasztott repó maradéka). A fájlkeresőnél (Ctrl+Shift+R) ugyanígy a kiválasztott repó legjobb 15 találata áll elöl, a vonal alatt a többi illeszkedés szerint.
  - `git grep --untracked` fut a háttérben (`textsearch.py`): a követett és az új fájlokban keres, a `.gitignore` szerint kihagyottakban és a bináris fájlokban nem.
  - Ezek a mappák akkor is kimaradnak, ha nincsenek kizárva vagy be vannak commitolva (`JUNK_DIRS`): `node_modules`, `bower_components`, `.venv`, `venv`, `site-packages`, `__pycache__`, `.mypy_cache`, `.pytest_cache`, `.ruff_cache`, `.tox`, `.gradle`, `.idea`, `.vs`.
  - Korlátok: repónként legfeljebb 1000 találat, fájlonként 100; a hosszú sorokból a találat környéke látszik. Új keresőszónál a még futó korábbi keresés leáll.
- **Többes kijelölés:** Shift+kattintás tartományt, Ctrl+kattintás egy-egy fájlt jelöl ki; a fájl jobbklikk-menüje ilyenkor az összes kijelölt fájlra vonatkozik.
- **Fájl jobbklikk:** visszaállítás (megerősítéssel; új fájlnál törlés, átnevezettnél az eredeti visszaállítása), átnevezés helyben, ugyanabban a mappában (F2-vel is; törölt fájlnál nem), teljes útvonal másolása. Pull request nézetben a visszaállítás tiltott.

### Commitok (bal alsó blokk)
- Az aktív repó (amelyiknek a fájlját nézed, vagy amelyikre utoljára kattintottál) commitjai, 50-esével („Továbbiak betöltése”).
- Színezés: kék ● = csak ezen az ágon lévő commit, szürke = az alapágról jövő; ⬆ = még nincs pusholva; ⑂ = merge commit. A sor buboréka a teljes üzenetet, a szerzőt és a dátumot mutatja.
- Commitra kattintva lenyílnak a fájljai; fájlra kattintva írásvédett diff (a szülőhöz képest, merge-nél az első szülőhöz).
- A fejlécben `alap: … ▾`: az alapág kézzel átállítható (repónként és águnként megjegyzi), vagy „Automatikus felismerés”.

### Alapág-felismerés (`history.detect_base`)
1. `branch.<ág>.vscode-merge-base` a git configban (a VS Code menti, ha benne hozod létre az ágat).
2. Az ág reflogja: „branch: Created from X”; ha „Created from HEAD”, akkor a HEAD reflogjából az ág létrehozásakor elhagyott ág.
3. A legközelebbi ág: a develop/main/master és az utóbbi 180 nap ágai közül az, amelyikhez képest a legkevesebb saját commit van (`git rev-list --count <jelölt>..HEAD`). A saját upstream és a belőle leágazott ágak kimaradnak.
4. Kézi felülírás (a beállításfájlban).

### Diffnézet (jobb oldal)
- Monaco diff két oszlopban (⇆: egy oszlop), nyelv szerinti színezéssel. Megnyitáskor az első változásra ugrik; F7 / Shift+F7 = következő / előző változás.
- A jobb oldal szerkeszthető (a munkakönyvtár fájlja); Ctrl+S ment, a BOM-ot és a sorvégeket megtartja. A mentetlen állapotot ● jelzi.
- Automatikus frissítés: 1,5 mp-enként figyeli a repókat (`git status --porcelain=v2`) és a megnyitott fájlt; külső módosításnál újratölt, mentetlen szerkesztésnél rákérdez.
- Fájllistában a fel/le nyilakkal lehet lépkedni.

## Felépítés

| Fájl | Szerep |
|---|---|
| `LiteDiff.pyw` | Indító |
| `litediff/app.py` | pywebview-ablak, a JS felé nyitott `Api` osztály, háttérfigyelő, beállítások, ikon, ideiglenes repók |
| `litediff/cli.py` | Parancssor: fájl, `--sor`, `fájl:sor` |
| `litediff/instance.py` | Egy példány: named pipe, a kérés átadása, az ablak előtérbe hozása |
| `litediff/gitops.py` | Állapot (`status_full`), repó felderítése egy fájlhoz (`locate`), fájltartalom revízióból/lemezről, mentés, ágak, ágváltás |
| `litediff/gitops_actions.py` | Visszaállítás, átnevezés, statisztika, commit, push, vágólap |
| `litediff/history.py` | Alapág-felismerés, commitlista, commitfájlok, pull request lista |
| `litediff/textsearch.py` | Szövegkeresés a repó fájljaiban (`git grep`), a szemét mappák kihagyásával |
| `litediff/web/` | `index.html`, `app.js`, `style.css`, ikon, `vendor/vs` (Monaco 0.58, MIT licenc) |
| `tools/make_icon.py` | Az ikon előállítása (Pillow) |
| `tests/` | pytest tesztek ideiglenes git repókkal |

- **Beállítások:** `%APPDATA%\LiteDiff\config.json` (repók, pull request nézet repónként, kézi alapágak). A felület apróságai (oszlopszélesség, összecsukott mappák, aktív repó) a WebView2 localStorage-ában vannak: `%APPDATA%\LiteDiff\webview`.
- **Memória:** a WebView2 GPU nélkül, egyetlen megjelenítő folyamattal fut (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` az `app.py`-ban); induláskor törli a WebView2 HTTP-gyorsítótárát, hogy mindig a friss felület töltődjön be.

## Fejlesztés

- Függőségek telepítése: `py -3.12 -m venv .venv` → `.venv\Scripts\python.exe -m pip install -r requirements.txt`
- Tesztek: `.venv\Scripts\python.exe -m pytest -q tests` (98 teszt, ~30 mp; a git hívások miatt lassabb)
- Ikon újrarajzolása: `.venv\Scripts\python.exe tools\make_icon.py`
- JS szintaxis-ellenőrzés: `node --check litediff\web\app.js`
- EXE készítése: `build.ps1` → `dist\LiteDiff.exe` (egyetlen fájl, ~15 MB; a WebView2 futtatókörnyezet a Windows 10/11 része)
