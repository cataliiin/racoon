# Racoon: plan de dezvoltare

Racoon este o extensie VS Code cu care omul verifică, bloc cu bloc, codul scris de un agent AI și îi trimite înapoi observații precise. [Descrierea completă a tool-ului](https://claude.ai/artifact/JkxuMN87TKTwnKPwKwy7tn) e în documentul separat; aici e ordinea de construcție.

Prima versiune se testează cu Claude Code.

## Decizii confirmate

| Decizie | Afectează |
| --- | --- |
| Stările, ciornele și comentariile se păstrează după commit | Etapa 1 |
| Fișierele noi se împart în blocuri pe funcții | Etapa 1 |
| Comentariul simplu și „Trimite” vin înaintea codului propus | Ordinea etapelor 2 și 3 |
| Interfața și mesajul pentru agent sunt doar în engleză | Toată interfața |

## Structura codului

```
src/
  core/       diff, blocuri, stări, urmărire, mesaj; fără vscode, fără acces la disc
  git/        rulează Git și citește fișierele; fără vscode
  session/    leagă core, git și datele salvate; fără vscode
  extension/  Tree View, comenzi, gazda panoului; singurul loc care importă vscode
  webview/    interfața panoului, în browser; primește doar date gata pregătite
  shared/     tipurile mesajelor dintre extensie și panou
test/
  unit/         core
  integration/  repo-uri Git temporare
  e2e/          extensia într-un VS Code real
  ui/           panoul deschis în browser, cu date de probă
```

Un test verifică automat că `core`, `git` și `session` nu importă `vscode`.

## Interfața și experiența de folosire

Scopul: să citești atent cât mai mult cod, cu cât mai puține clicuri și fără să pierzi vreodată ce ai scris.

**Panoul arată un fișier întreg, nu un bloc izolat.** Blocurile stau unul sub altul, ca să vezi contextul. Blocul activ e evidențiat, iar cele OK se restrâng la o linie.

**Fluxul principal merge din tastatură:**

| Tastă | Acțiune |
| --- | --- |
| `Alt+J` / `Alt+K` | Blocul anterior / următor |
| `Alt+A` | OK, apoi trece singur la următorul bloc de verificat, chiar în alt fișier |
| `Alt+C` | Comentează |
| `Alt+P` | Propune cod |
| `Alt+X` | Scoate modificarea |
| `Alt+D` | Șterge ciorna |
| `Alt+U` | Anulează ultima decizie |
| `Alt+Enter`, `Ctrl+S`, `Alt+Q` | Pentru varianta ta: gata, scrie în fișier, renunță |
| `Alt+Shift+J` / `Alt+Shift+K` | Fișierul anterior / următor |
| `Alt+M` | „Review and Send” |
| `Alt+W` | Comentează tot fișierul |
| `Alt+O` | Deschide fișierul real alături, la linia blocului |
| `Esc` | Iese din editare, iar ciorna rămâne |

**Reguli de UX**

- **Citire:** culori de sintaxă, evidențierea cuvintelor schimbate în linie, culorile și fontul temei tale, inclusiv contrast ridicat.
- **Fără „Salvează”:** ciorna se salvează pe măsură ce scrii.
- **Istoric la locul lui:** comentariul trimis apare deasupra codului nou, ca să compari imediat cu ce ai cerut.
- **Progres:** „12 din 15 verificate” e mereu vizibil, la fel și numărul ciornelor.
- **Înainte de trimitere** poți previzualiza mesajul; după, afli clar că e copiat și ce ai de făcut.
- **Nicio stare fără explicație:** fără repo Git, fără modificări, totul verificat și erorile au fiecare mesajul lor.
- **Fără OK în masă.** Nu există „Ok pe tot fișierul”, fiindcă ar marca drept verificat cod necitit.
- **Fișierele generate** (lockfile-uri, cod minificat) apar la sfârșitul listei, restrânse, dar apar.
- Starea se vede din text și iconiță, nu doar din culoare. Totul se poate folosi din tastatură.

**Cazuri lămurite la revizuire**

- OK pe un bloc cu ciornă cere confirmare, fiindcă șterge ciorna.
- Un comentariu nou pe un bloc OK îi retrage aprobarea.
- După „Aplică direct”, blocul devine OK doar dacă tot ce conține a fost scris de tine; dacă s-a unit cu altă modificare, rămâne de verificat.
- „Aplică direct” refuză și fișierele nesalvate din editor, cele care nu sunt UTF-8 și linkurile simbolice.
- Mesajul e Markdown, cu comentariile numerotate. Codul stă între marcaje ```, ca indentarea lui să ajungă exactă la agent.

## Etapa 0: scheletul

- [x] TypeScript în mod strict, împachetare cu esbuild, teste cu `node --test`
- [x] Extensie minimă, cu o listă goală în bara laterală
- [x] Scripturi: `build`, `typecheck`, `test`, `test:e2e`, `package`

**Gata când:** extensia pornește într-un VS Code real, iar toate scripturile trec.

## Etapa 1: lista și verificarea

### Citirea modificărilor

- [x] Selectorul „Verifică de la”: „Modificări necomise” sau „Ultimele N commituri”, ales din istoric
- [x] Punctul ales se salvează ca hash de commit, deci nu alunecă atunci când agentul mai face un commit
- [x] Compararea punctului ales cu fișierele de pe disc, inclusiv fișierele noi neadăugate în Git
- [x] Indexul Git al utilizatorului nu se modifică niciodată
- [x] Apar și modificările fără linii de cod: redenumiri, fișiere binare, fișiere goale, permisiuni

### Blocurile

- [x] Numele funcției se deduce din text; dacă nu e sigur, se afișează doar liniile
- [x] Fișierele noi se împart pe funcții, iar fiecare linie aparține exact unui bloc

### Stările

- [x] OK reține amprenta textului și locul din cod
- [x] La orice nepotrivire, blocul redevine `needs_review`
- [x] OK se aplică pe textul afișat; dacă fișierul s-a schimbat între timp, aprobarea e refuzată
- [x] Salvare locală în spațiul de stocare al extensiei, în afara proiectului

### Interfața

- [x] Tree View cu fișiere, blocuri, stări și numărul celor rămase
- [x] Panou cu toate blocurile fișierului, culori de sintaxă și cuvintele schimbate
- [x] Navigare completă din tastatură și deschiderea fișierului real
- [x] Codul e afișat ca text, sub un Content Security Policy strict; caracterele invizibile sunt marcate
- [x] Actualizare automată la schimbarea fișierelor și la commit

**Gata când:** agentul modifică un proiect, tu dai OK pe blocuri, agentul mai schimbă unul, iar la verificat revine doar acela.

## Etapa 2: comentariile și „Trimite”

- [x] Ciornă de comentariu pe bloc, cu editare și ștergere
- [x] Avertizarea „codul s-a schimbat de când ai comentat”
- [x] Compunerea mesajului: fișier, funcție, linii, cod actual, comentariu, lista blocurilor verificate
- [x] „Trimite” copiază mesajul și trece blocurile în `sent`; dacă scrierea în clipboard eșuează, ciornele rămân neatinse
- [x] Un bloc `sent` redevine `needs_review` când se schimbă
- [x] Comentariul al cărui bloc nu mai e găsit urcă la nivel de fișier

**Gata când:** o rundă completă cu Claude Code merge cap-coadă: comentezi, trimiți, agentul modifică, iar lista arată ce s-a schimbat.

## Etapa 3: codul propus

- [x] Copie editabilă a blocului, fără să atingă fișierul real
- [x] Trimitere cu ori fără comentariu; cât de liber e agentul se spune în comentariu
- [x] „Aplică direct”: scrie în fișier și marchează blocul OK
- [x] Dacă blocul s-a schimbat sau fișierul are modificări nesalvate în editor, avertizează și nu scrie

**Gata când:** „Aplică direct” schimbă exact blocul ales, păstrează terminațiile de linie și nu suprascrie niciodată o modificare apărută între timp.

## Etapa 4: istoricul

- [x] Comentariul trimis rămâne vizibil o rundă, cu codul vechi alături
- [x] Urmărire pe rând: același loc, modificat pe loc, mutat aproape identic, altfel la nivel de fișier
- [x] Dismiss, „Retrimite” și închiderea la OK
- [x] Întrebarea „Retrimiți sau renunți?” pentru blocurile rămase identice

**Gata când:** fiecare rând din tabelul de urmărire al documentului are un test, inclusiv cazurile ambigue.

## Etapa 5: fișierul întreg în panou (scoasă)

Căsuța „Whole file” din panou a fost înlocuită de verificarea în editor, din etapa 6.

## Etapa 6: verificarea în editor și comentariul pe fișier

- [x] Comentariu general pe fișier, din panou, din listă și din editor; pleacă în același mesaj, înaintea blocurilor
- [x] Comentariul pe fișier nu schimbă starea blocurilor; dacă fișierul are blocuri OK, mesajul spune că ele se ating doar dacă o cere comentariul
- [x] Două moduri, cu aceleași stări și ciorne: panoul Racoon sau editorul obișnuit
- [x] În editor: blocuri evidențiate după stare, linii noi colorate, codul vechi lângă linie sau la hover
- [x] Acțiunile stau deasupra blocului, în meniul contextual și pe taste
- [x] Comentariile se scriu în linie, prin mecanismul nativ din VS Code
- [x] Cu modificări nesalvate în fișier, blocurile se mută odată cu textul; un bloc editat dispare până la salvare

Diferență față de panou: textul dintr-o căsuță de comentariu din editor devine ciornă abia la „Save Draft”, fiindcă VS Code nu anunță extensia în timp ce scrii.

**Gata când:** o rundă întreagă se poate face fără să ieși din editor.

## Etapa 7: varianta ta de cod, în editorul real

- [x] „Propose Code” deschide fișierul real, cu IntelliSense; modificarea rămâne nesalvată până decizi
- [x] „Propose to Agent”: codul devine ciornă, iar fișierul revine cum era
- [x] „Write to File” sau `Ctrl+S`: codul se scrie direct, iar blocul devine OK
- [x] După scrierea directă, comentariul rămâne și se referă la blocul nou; mesajul spune că acel cod e scris de tine
- [x] Modificările din afara blocului, de exemplu un import adăugat automat, pleacă împreună cu propunerea
- [x] Cu auto-save pornit, fișierul e adus la loc; ce scrie agentul între timp nu se pierde
- [x] Contor „Block 2/5 · File 1/3” în editor și în panou

- [x] Propunerea se arată ca diferență față de bloc, colorată, sub bloc și în panou

Înlocuiește copia editabilă din etapa 3, care nu avea IntelliSense.

**Gata când:** ambele variante merg din tastatură și niciuna nu pierde cod scris de tine sau de agent.

## Etapa 8: interfață mai simplă

- [x] `Alt+J` merge înapoi, `Alt+K` înainte, la fel în panou și în editor
- [x] Lista din stânga evidențiază blocul curent, din editor sau din panou
- [x] Fiecare stare are un singur semn: linia colorată pe carduri, pictograma blocului în listă; fișierele și folderele gata au doar numele verde
- [x] Deasupra blocului rămân doar poziția, OK, comentariul și codul propus
- [x] Navigare între blocuri în bara de jos

Un card plutitor peste cod nu e posibil: VS Code ține meniul acela (`editor/content`) printre API-urile propuse, pe care o extensie obișnuită nu le poate folosi.

**Gata când:** toate acțiunile de deasupra unui bloc se văd fără derulare și într-un editor îngust.

## Etapa 9: modificările tale se pot da înapoi

- [x] Un bloc scris direct în fișier apare ca „Edited by you”, în editor, în listă și în panou
- [x] „Undo” restaurează codul dinainte, cu avertisment, și pe rând dacă ai modificat de mai multe ori
- [x] Cod schimbat între timp de agent nu se suprascrie
- [x] Săgeți între blocuri deasupra fiecărui bloc, la capătul celor lungi și în bara de titlu

**Gata când:** după „Undo”, fișierul e identic cu cel de dinaintea modificării.

## Etapa 10: lista pe foldere și acțiuni în masă

- [x] Ierarhie de foldere sau listă simplă, ținută minte pe proiect
- [x] OK pe fișier, folder, selecție sau toate fișierele generate, cu „Undo”
- [x] Ciornele netrimise nu se pierd: blocurile lor sunt sărite
- [x] Ce e OK stă într-o secțiune separată, pliabilă, în josul barei laterale

Ordinea din listă rămâne ordinea de citire, deci folderele nu sunt mutate înaintea fișierelor.

**Gata când:** un folder întreg se aprobă și se dă înapoi din două clicuri.

## Etapa 11: recapitularea mesajului

- [x] O singură listă: mesajul formatat, cu ciornele editabile și acțiunile lor chiar în el
- [x] Ciorne păstrate pentru mai târziu, notă generală, opțiuni de formă
- [x] Copiere fără trimitere, ultimul mesaj copiat din nou, trimitere dată înapoi
- [x] Previzualizare formatată, construită din aceleași bucăți ca textul copiat, nu din HTML

Ordinea rămâne cea din proiect, iar textul final nu se editează în ecran: altfel n-ar mai corespunde cu ciornele. Pentru asta există „Edit a copy”.

**Gata când:** ce se copiază este identic cu ce arată ecranul.

## Etapa 12: cod vechi înapoi și editare în panou

- [x] „Revert change”, fără să presupună cine a scris codul
- [x] Scurtături pentru toți pașii, inclusiv „Undo” după ce ai trecut la blocul următor
- [x] „Undo” pune modificarea la loc, cu ciorna ei, și după repornire sau după alte schimbări în fișier
- [x] Mesajul îi spune agentului ce ai scos, ca să nu refacă
- [x] Editor de cod în panou (CodeMirror), cu ciorna salvată singură și trecere în editorul VS Code

VS Code ține butoanele din titlul unei bare cu mai multe liste (`viewContainer/title`) printre API-urile propuse. Ele apar acolo doar când bara are o singură listă. Cu „Ok” ca secțiune separată, butoanele stau pe rândul „Changes”, ca la Source Control.

Două blocuri cu aceeași modificare își pot prelua identificatorul unul altuia. De aceea, editorul din panou își urmează ciorna, nu identificatorul blocului.

Un commit nou închide revenirile făcute înainte de el, ca și celelalte decizii.

**Gata când:** după revenire și „Undo”, fișierul e identic, octet cu octet.

## Etapa 13: setări și scurtături editabile

- [x] Setările folosesc pagina VS Code, deschisă filtrat din meniul `…` al listei
- [x] Scurtăturile sunt comenzi VS Code și în panou, deci se schimbă din Keyboard Shortcuts, o singură dată pentru ambele locuri
- [x] Scurtăturile se pot opri toate, iar afișarea lor se poate ascunde
- [x] Fișierele se deschid peste panou sau alături
- [x] Numărul de linii din jurul unei modificări se alege; se schimbă doar afișarea, blocurile se recunosc tot după 3 linii

O extensie nu poate întreba VS Code ce taste a ales utilizatorul. Racoon citește `keybindings.json` doar ca să le afișeze; pe o mașină la distanță și în profilurile VS Code separate, butoanele arată tastele implicite.

**Gata când:** o tastă schimbată merge în panou și apare pe buton fără repornire.

## Etapa 14: fișiere ignorate

- [x] Reguli ca în `.gitignore`, ținute local pentru fiecare proiect, în afara repo-ului; potrivirea o face Git
- [x] Ce e ignorat stă în secțiunea „Ignored”: nu cere OK, dar se vede și se poate deschide
- [x] „Ignore” și „Stop Ignoring” din listă, „Edit Ignore Rules” pentru text
- [x] Un fișier cu comentarii nu dispare din listă; OK-urile se păstrează cât timp fișierul e ignorat

**Gata când:** nicio modificare nu dispare fără urmă și niciun comentariu nu se pierde din cauza unei reguli.

## Etapa 15: lucrul obișnuit și navigarea

- [x] Blocurile se pot ascunde din editoare, cu o tastă sau din setări; ce deschizi din Racoon rămâne marcat
- [x] Navigarea sare peste ce e Ok, dacă nu ceri altfel din setări
- [x] „Saved for later” are tabul lui în „Review and Send”
- [x] Varianta ta poate cuprinde și linii din jurul blocului, în panou și în editor, fără ca blocul să se schimbe
- [x] Cardul la care se referă scurtăturile iese clar în evidență

**Gata când:** poți lucra într-un fișier modificat fără nimic de la Racoon în el și fără să oprești extensia.

## Folosire pe un proiect real

Toate etapele sunt construite; urmează perioada de probă, cu Claude Code. De urmărit:

- Te întorci la Source Control? Pentru ce?
- Câte blocuri are o rundă și de la câte începi să dai OK fără să citești?
- De câte ori ai vrut să scrii cod în loc de comentariu?
- S-a pierdut vreun comentariu sau a apărut pe blocul greșit?

Răspunsurile decid ce simplificăm sau scoatem.

## Riscuri

| Risc | Cum îl reducem |
| --- | --- |
| Un bloc necitit apare ca OK | Potrivire strictă; teste cu blocuri identice în același fișier, cod mutat și schimbarea punctului de pornire |
| O modificare lipsește din listă | Teste pe repo-uri reale: fără commituri, redenumiri, conflicte, nume cu spații și diacritice, CRLF |
| Fișierele noi au identitate slabă, fiindcă nu există versiune veche | OK rămâne doar pe text identic și dacă blocul și-a păstrat ordinea față de celelalte; la duplicate adăugate sau șterse, se recitește |
| Prea multe blocuri de citit | Progres vizibil și tastatură; fișierele generate stau la sfârșit |
| Repo mare, actualizare lentă | O singură actualizare odată; măsurăm înainte de a optimiza |

## În afara primei versiuni

Review făcut de AI, răspunsurile agentului în extensie, trimitere automată în chat, lucru în echipă, blocarea commitului.
