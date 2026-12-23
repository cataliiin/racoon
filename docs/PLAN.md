# Racoon: plan de dezvoltare

Racoon este o extensie VS Code cu care omul verifică, bloc cu bloc, codul scris de un agent AI și îi trimite înapoi observații precise. [Descrierea completă a tool-ului](https://claude.ai/artifact/JkxuMN87TKTwnKPwKwy7tn) e în documentul separat; aici e ordinea de construcție.

Prima versiune se testează cu Claude Code.

## Decizii confirmate

| Decizie | Afectează |
| --- | --- |
| Stările, ciornele și comentariile se păstrează după commit | Etapa 1 |
| Fișierele noi se împart în blocuri pe funcții | Etapa 1 |
| Comentariul simplu și „Trimite” vin înaintea codului propus | Ordinea etapelor 2 și 3 |

## Structura codului

```
src/
  core/       diff, blocuri, stări, urmărire, mesaj; fără vscode, fără acces la disc
  git/        rulează Git și citește fișierele; fără vscode
  session/    leagă core, git și datele salvate; fără vscode
  extension/  Tree View, panou webview, comenzi; singurul loc care importă vscode
test/
  unit/         core
  integration/  repo-uri Git temporare
  e2e/          extensia într-un VS Code real
```

Un test verifică automat că `core`, `git` și `session` nu importă `vscode`.

## Etapa 0: scheletul

- [ ] TypeScript în mod strict, împachetare cu esbuild, teste cu `node --test`
- [ ] Extensie minimă, cu o listă goală în bara laterală
- [ ] Scripturi: `build`, `typecheck`, `test`, `test:e2e`, `package`

**Gata când:** extensia pornește într-un VS Code real, iar toate scripturile trec.

## Etapa 1: lista și verificarea

### Citirea modificărilor

- [ ] Selectorul „Verifică de la”: „Modificări necomise” sau „Ultimele N commituri”, ales din istoric
- [ ] Punctul ales se salvează ca hash de commit, deci nu alunecă atunci când agentul mai face un commit
- [ ] Compararea punctului ales cu fișierele de pe disc, inclusiv fișierele noi neadăugate în Git
- [ ] Indexul Git al utilizatorului nu se modifică niciodată
- [ ] Apar și modificările fără linii de cod: redenumiri, fișiere binare, fișiere goale, permisiuni

### Blocurile

- [ ] Numele funcției se deduce din text; dacă nu e sigur, se afișează doar liniile
- [ ] Fișierele noi se împart pe funcții, iar fiecare linie aparține exact unui bloc

### Stările

- [ ] OK reține amprenta textului și locul din cod
- [ ] La orice nepotrivire, blocul redevine `needs_review`
- [ ] OK se aplică pe textul afișat; dacă fișierul s-a schimbat între timp, aprobarea e refuzată
- [ ] Avertizare când un commit scoate din „Modificări necomise” blocuri neverificate
- [ ] Salvare locală în spațiul de stocare al extensiei, în afara proiectului

### Interfața

- [ ] Tree View cu fișiere, blocuri, stări și numărul celor rămase
- [ ] Panou cu diff-ul, OK, „Următorul” și deschiderea fișierului real
- [ ] Navigare completă din tastatură
- [ ] Codul e afișat ca text, sub un Content Security Policy strict; caracterele invizibile sunt marcate
- [ ] Actualizare automată la schimbarea fișierelor și la commit

**Gata când:** agentul modifică un proiect, tu dai OK pe blocuri, agentul mai schimbă unul, iar la verificat revine doar acela.

## Etapa 2: comentariile și „Trimite”

- [ ] Ciornă de comentariu pe bloc, cu editare și ștergere
- [ ] Avertizarea „codul s-a schimbat de când ai comentat”
- [ ] Compunerea mesajului: fișier, funcție, linii, cod actual, comentariu, lista blocurilor verificate
- [ ] „Trimite” copiază mesajul și trece blocurile în `sent`; dacă scrierea în clipboard eșuează, ciornele rămân neatinse
- [ ] Un bloc `sent` redevine `needs_review` când se schimbă
- [ ] Comentariul al cărui bloc nu mai e găsit urcă la nivel de fișier

**Gata când:** o rundă completă cu Claude Code merge cap-coadă: comentezi, trimiți, agentul modifică, iar lista arată ce s-a schimbat.

## Pauză: folosire pe un proiect real

Câteva zile de lucru normal înainte de etapa 3. De urmărit:

- Te întorci la Source Control? Pentru ce?
- Câte blocuri are o rundă și de la câte începi să dai OK fără să citești?
- De câte ori ai vrut să scrii cod în loc de comentariu?
- S-a pierdut vreun comentariu sau a apărut pe blocul greșit?

Răspunsurile decid dacă etapele 3 și 4 rămân așa cum sunt scrise.

## Etapa 3: codul propus

- [ ] Copie editabilă a blocului, fără să atingă fișierul real
- [ ] Trimitere ca „folosește-l exact așa” sau ca schiță, cu ori fără comentariu
- [ ] „Aplică direct”: scrie în fișier și marchează blocul OK
- [ ] Dacă blocul s-a schimbat sau fișierul are modificări nesalvate în editor, avertizează și nu scrie

**Gata când:** „Aplică direct” schimbă exact blocul ales, păstrează terminațiile de linie și nu suprascrie niciodată o modificare apărută între timp.

## Etapa 4: istoricul

- [ ] Comentariul trimis rămâne vizibil o rundă, cu codul vechi alături
- [ ] Urmărire pe rând: același loc, modificat pe loc, mutat aproape identic, altfel la nivel de fișier
- [ ] Dismiss, „Retrimite” și închiderea la OK
- [ ] Întrebarea „Retrimiți sau renunți?” pentru blocurile rămase identice

**Gata când:** fiecare rând din tabelul de urmărire al documentului are un test, inclusiv cazurile ambigue.

## Riscuri

| Risc | Cum îl reducem |
| --- | --- |
| Un bloc necitit apare ca OK | Potrivire strictă; teste cu blocuri identice în același fișier, cod mutat și schimbarea punctului de pornire |
| O modificare lipsește din listă | Teste pe repo-uri reale: fără commituri, redenumiri, conflicte, nume cu spații și diacritice, CRLF |
| Fișierele noi au identitate slabă, fiindcă nu există versiune veche | OK rămâne doar dacă textul e unic în fișier și ordinea blocurilor nu s-a schimbat |
| Prea multe blocuri de citit | Progres vizibil și tastatură; separarea fișierelor generate se decide după pauza de folosire |
| Repo mare, actualizare lentă | O singură actualizare odată; măsurăm înainte de a optimiza |

## În afara primei versiuni

Review făcut de AI, răspunsurile agentului în extensie, trimitere automată în chat, lucru în echipă, blocarea commitului.
