# Racoon

Extensie VS Code cu care verifici, bloc cu bloc, codul scris de un agent AI. Tu citești și decizi; Racoon ține minte ce ai verificat și adună observațiile tale într-un singur mesaj pentru agent.

Interfața e în engleză. Rulează local: fără server, fără cheie API. Codul ajunge la agent doar când lipești tu mesajul în chat.

## Cum lucrezi

1. Agentul modifică proiectul, iar blocurile schimbate apar în bara laterală, la Racoon.
2. Citești fiecare bloc și decizi: Ok, un comentariu, varianta ta de cod sau codul vechi înapoi.
3. „Review and Send” arată tot ce pleacă la agent. De acolo copiezi mesajul și îl lipești în chat.
4. După ce agentul modifică, revin la verificat doar blocurile schimbate, cu ce ai cerut afișat deasupra.

Un bloc Ok e încheiat: ca să-l comentezi sau să propui cod, dai întâi „Undo”. La fel și un fișier în care totul e Ok.

## Taste

Aceleași în panoul Racoon și în editor, chiar și în timp ce scrii. Pe macOS, `Ctrl+Alt` în loc de `Alt`. Le schimbi sau le scoți din meniul `…` al listei, „Keyboard Shortcuts”; o schimbare e valabilă în ambele locuri, iar butoanele arată tasta ta. Pe Windows și Linux evită `Alt` cu `F`, `E`, `S`, `V`, `G`, `R`, `T` sau `H`: deschid meniurile VS Code.

| Taste | Acțiune |
| --- | --- |
| `Alt+J` / `Alt+K` | Blocul anterior / următor care nu e Ok |
| `Alt+Shift+J` / `Alt+Shift+K` | Fișierul anterior / următor cu ceva de verificat |
| `Alt+A` | Ok, apoi blocul următor |
| `Alt+C` | Comentează blocul |
| `Alt+W` | Comentează tot fișierul |
| `Alt+P` | Scrii varianta ta de cod |
| `Alt+X` | Scoate modificarea din fișier și pune la loc codul vechi |
| `Alt+D` | Șterge ciorna blocului; `Alt+U` o aduce înapoi |
| `Alt+U` | Anulează decizia de la blocul curent sau, dacă nu are, ultima decizie luată |
| `Alt+M` | Deschide „Review and Send” |
| `Alt+B` | Ascunde sau arată blocurile în editoare |
| `Alt+O` | În panou deschide fișierul; în editor compară cu versiunea veche |

Cât timp scrii o variantă de cod:

| Taste | Acțiune |
| --- | --- |
| `Alt+Enter` | Gata: varianta rămâne ca propunere pentru agent |
| `Ctrl+S` | Scrie varianta direct în fișier, fără agent; în panou, și după ce ai închis editorul |
| `Alt+Q` | Renunță la ce ai scris acum; în panou, `Alt+U` o aduce înapoi |
| `Alt+O` | Din panou, continuă în editorul VS Code |
| `Ctrl+Enter` | Într-un comentariu: gata, ciorna e salvată |

## Fișiere ignorate

Click dreapta pe un fișier sau folder din listă, apoi „Ignore”: trece în secțiunea „Ignored” și nu mai cere Ok. Secțiunea rămâne la vedere, închisă, cu numărul de fișiere; un click pe un fișier arată ce s-a schimbat în el, iar „Stop Ignoring” îl aduce înapoi, cu Ok-urile pe care le avea.

„Edit Ignore Rules”, din meniul `…` al listei, deschide regulile ca text, cu sintaxa din `.gitignore`. Se aplică la salvare. Regulile sunt doar ale tale, pentru proiectul deschis, și stau în afara lui: nu apar în `git status` și nu ajung la colegi.

Un fișier cu comentarii rămâne în listă până le închizi, chiar dacă o regulă îl acoperă. Ca la Git, un fișier dintr-un folder ignorat nu poate fi scos separat: scrie `/dist/*` în loc de `/dist/`, apoi `!/dist/fisier.ts`.

## Setări

Din meniul `…` al listei, „Settings” deschide setările Racoon din VS Code:

| Setare | Ce face | Implicit |
| --- | --- | --- |
| `racoon.openInEditor` | Fișierul deschis din panou apare peste panou sau alături, în paralel | peste panou |
| `racoon.blocksInEditors` | Blocurile apar doar în fișierele deschise din Racoon sau în orice fișier modificat; `Alt+B` o schimbă | doar în cele deschise din Racoon |
| `racoon.navigateOkBlocks` | Navigarea se oprește și la blocurile și fișierele Ok | nu |
| `racoon.contextLines` | Câte linii neschimbate se văd în panou deasupra și dedesubtul unei modificări, între 0 și 50. Contează doar la afișare: ce e Ok rămâne Ok | 3 |
| `racoon.shortcuts.showHints` | Arată tastele pe butoane și în explicații | da |
| `racoon.shortcuts.enabled` | Pornește sau oprește toate scurtăturile Racoon | da |

## Codul vechi înapoi

„Revert change” scoate o modificare din fișier, fără să mai întrebi agentul: codul vechi revine, codul adăugat dispare, iar cel șters e pus la loc. „Bring change back” anulează.

Dacă ai scris și tu în bloc, direct în fișier, butonul devine „Revert all, my edit too”. Ca să scoți doar codul tău, folosește „Undo my edit”. O variantă încă netrimisă nu e în fișier, deci butonul nu o privește.

Blocul se mută la „Ok”, iar mesajul îi spune agentului ce ai scos, ca să nu refacă modificarea. „Undo” o pune la loc, împreună cu ciorna ei, cât timp locul din fișier nu s-a schimbat și nu ai făcut commit. Dacă fișierul nou nu mai are nimic în el, se șterge; un fișier șters revine întreg.

## Varianta ta de cod

În panou scrii chiar sub bloc, într-un editor mic: culori, sugestii din cuvintele fișierului, căutare, mai multe cursoare, `Ctrl+/`, `Ctrl+D`, indentare. Se salvează singur ca ciornă pentru agent. „Write to file” o scrie direct în fișier și marchează blocul Ok.

Trebuie să schimbi ceva și lângă bloc? „↑ Extend 10 lines” și „↓ Extend 10 lines”, din dreapta editorului mic, sus și jos, aduc liniile vecine. Ce schimbi în ele se marchează cu portocaliu și pleacă la agent separat, ca modificare în același fișier; liniile neatinse nu se trimit.

Dacă agentul poate schimba ceva la codul tău, spune-i în comentariu, sub cod. „Delete draft” șterge ciorna cu tot cu comentariu, iar `Alt+U` o aduce înapoi.

Editorul mic nu are IntelliSense și nu arată erorile, fiindcă VS Code nu lasă extensiile să pună editorul lui într-o pagină. „Continue in VS Code editor” îți duce textul în editorul adevărat.

Agentul a făcut deja commit? Din „Review From…” alegi primul commit de verificat; tot ce urmează după el intră în listă. Sus vezi ce vei verifica, iar „Everything not pushed yet” ia dintr-un clic toate commiturile netrimise pe server.

## Mesajul pentru agent

Ecranul „Review and Send” are în dreapta mesajul formatat, pe care îl modifici chiar acolo, iar în stânga instrucțiunile generale, opțiunile și ultimul mesaj. „Plain text” arată exact ce se copiază: Markdown, cu comentariile numerotate ca agentul să răspundă pe rând.

- Corectezi comentariile și codul propus direct acolo. Cu „Send later” un comentariu trece în tabul „Saved for later”, unde îl poți modifica, șterge sau pune înapoi cu „Add to message”.
- „Delete all…”, în josul ecranului, șterge toate comentariile și codul propus netrimise, inclusiv ce ai lăsat pe mai târziu. Întreabă înainte, iar notificarea are „Undo”.
- „General instructions” se referă la toată modificarea, de exemplu „Run the tests when you are done.”. Cu „Reuse in the next messages” rămâne și data viitoare.
- Din „Also tell the agent” alegi dacă mesajul citează codul actual, spune ce să nu schimbe și cere un răspuns scurt.
- Vezi ce ai mai cerut și nu s-a schimbat încă: „Ask again” pune cererea în mesaj, „Drop” renunță la ea.
- Butoanele de copiere sunt în josul paginii. „Copy only” doar copiază. „Copy and mark as sent” (`Ctrl+Enter`) încheie runda, iar „Undo” transformă comentariile la loc în ciorne, cât timp proiectul e deschis.
- „Edit a copy” deschide o copie pe care o poți modifica de mână.

Pentru o trimitere rapidă, fără ecran, rulează din paleta de comenzi „Racoon: Copy Message and Mark as Sent”.

## Lista din stânga

Un pătrat galben înseamnă bloc de citit: `+` nou, `−` șters, `•` modificat. Bara are două secțiuni: „Changes”, unde scrie și de unde se consideră modificările, și „Ok”, în josul barei, pliată, unde se mută ce ai terminat. Un fișier verificat pe jumătate apare în ambele, fiecare cu blocurile lui; când totul din el e Ok, numele se face verde.

Butoanele de pe rândul „Changes”, de la stânga la dreapta: „Review and Send” (când ai ciorne), „Review From…”, editor sau panou, foldere sau listă, reîmprospătare.

„View as Tree” și „View as List” schimbă între foldere și lista simplă de fișiere.

Când ai încredere într-o modificare, bifa dublă de pe un fișier sau folder dă Ok la tot ce e în el. Merge și pe mai multe rânduri selectate cu `Ctrl` sau `Shift`, cu `Alt+A`. Poți da înapoi din notificare sau, mai târziu, din secțiunea „Ok”, cu „Undo Ok”. „Undo All Ok”, de pe rândul secțiunii, le trimite pe toate înapoi la verificat; fișierele nu se schimbă, iar notificarea are „Undo”. Blocurile cu ciornă netrimisă sunt sărite, ca să nu se piardă. „Ok All Generated Files”, din meniul `…` al listei, face același lucru pentru fișierele generate, cum e `package-lock.json`.

## Când lucrezi normal

Fișierele pe care le deschizi tu rămân curate: fără evidențiere, acțiuni, comentarii sau scurtături Racoon. Blocurile apar doar în cele deschise din Racoon, până le închizi. `Alt+B` le arată în orice fișier modificat, iar încă un `Alt+B` le ascunde din nou, și din cele deschise din Racoon. Alegerea se ține minte.

În panou, un fișier în care totul e Ok se deschide cu tot codul la vedere. Cât timp mai ai ceva de verificat în el, blocurile Ok se strâng, ca să rămână loc pentru celelalte; se deschid cu un click, aici sau în listă.

## Ce card răspunde la taste

În panou, scurtăturile se referă la un singur bloc: cel cu chenar în culoarea statusului și butonul „Ok” plin. La celelalte tastele de pe butoane sunt estompate. Când lucrezi în altă parte din VS Code, chenarul se subțiază și se estompează toate.

## Direct în editor

De pe rândul „Changes”, „Review in the Editor” mută verificarea în editorul obișnuit: fișierul întreg, cu blocurile evidențiate și acțiunile deasupra fiecăruia. „Review in the Racoon Panel” te aduce înapoi. Ciornele și stările sunt aceleași în ambele.

Cât timp scrii o variantă, ai culorile și IntelliSense-ul obișnuite. „Propose to Agent” o păstrează ca ciornă și aduce fișierul la loc; „Write to File” o salvează și marchează blocul Ok. Dacă ai și un comentariu, pleacă la agent cu referire la codul nou.

Poți modifica orice în fișier, nu doar blocul. Ce e în afara lui se marchează tot cu portocaliu, iar deasupra blocului scrie, de exemplu, „+2 changes elsewhere”; un clic te duce la următoarea.

Sub bloc vezi ce schimbă propunerea ta: verde ce adaugi, roșu ce scoți.

Un bloc scris de tine apare ca „Edited by you”. „Undo” aduce înapoi codul dinainte, după ce confirmi; comentariile rămân.

Săgețile de deasupra fiecărui bloc și cele din dreapta sus sar între blocuri. În josul ferestrei ai și `↑ Block 2/5 · File 1/3 ↓`; un clic pe poziție deschide lista tuturor blocurilor. Lista din stânga evidențiază blocul la care ești. Compararea cu versiunea veche și comentariul pe tot fișierul sunt în dreapta sus.

Fișierele șterse și cele binare se deschid tot în panou.

## Dezvoltare

| Comandă | Ce face |
| --- | --- |
| `npm run typecheck` | Verifică tipurile |
| `npm test` | Teste pentru logică, pe repo-uri Git temporare |
| `npm run test:e2e` | Extensia într-un VS Code real, cu profil separat |
| `npm run ui` | Panoul în browser, cu un proiect de probă |
| `npm run package` | Creează fișierul `.vsix` |

Planul și deciziile sunt în `docs/PLAN.md`.
