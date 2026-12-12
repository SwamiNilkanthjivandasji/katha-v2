# ટોપિક કથા

ગુજરાતી વિષયવાર કથા અને શાસ્ત્રના અભ્યાસ માટે ઑફલાઇન વાંચન ધરાવતી વેબ એપ.

## વાંચન અને અભ્યાસ

- દરેક પ્રકરણનું વાંચનસ્થાન, તાજેતરમાં વાંચેલી કથાઓ અને “આગળ વાંચો”.
- ગુજરાતી/અંગ્રેજી અંકો સમજી શકતી શોધ, સંબંધિત વાક્યનું પૂર્વદર્શન અને પ્રકરણમાં શબ્દ શોધ.
- બુકમાર્ક, પ્રકરણ સૂચિ, સતત વાંચન, દિવસ/રાત્રિ થીમ અને કથા મોડ.
- વ્યક્તિગત હાઇલાઇટ, ટૅગ અને સમજણ; મૂળ શાસ્ત્રનું લખાણ અલગ રહે છે.
- “આજની કથા”: પ્રસંગો/પ્રકરણોની સંદર્ભવાળી નકલ, વ્યક્તિગત મુદ્દા, ક્રમ, પ્રારંભ અને અંતિમ સાર.
- વ્યક્તિગત નોંધોનું auto-save, અધૂરી નોંધ પાછી મેળવવી અને બેકઅપ/પુનઃપ્રાપ્તિ.
- વ્યક્તિગત નોંધો, બુકમાર્ક, વાંચનસ્થાન, હાઇલાઇટ અને કથા-તૈયારીનું પોતાના Firebase ખાતામાં સિંક.
- મૂળ કથાના ફેરફારો માટે આવૃત્તિ ચકાસણી, સંઘર્ષ હોય ત્યારે પસંદગી અને સ્થાનિક પાછલી આવૃત્તિઓ.

## કોડ અને કથાની સામગ્રી

આ રિપોઝિટરીમાં એપનો કોડ છે. `main`માં પુશ થતાં હાલનો GitHub Actions workflow Firebase Hosting પર એપ deploy કરે છે.

કથાનું લખાણ Firebase Firestoreના `kathas` સંગ્રહમાં છે. સ્થાનિક `topics/` અને `shastra/` ફોલ્ડર Gitમાં ignore થાય છે. તેમની Markdown/text ફાઇલો માટે:

```powershell
python scripts/upload_to_firebase.py
```

નવી upload script પહેલાંની સ્થિતિ અને સર્વરની આવૃત્તિ તપાસે છે. બંને તરફ ફેરફાર થયો હોય અથવા પહેલાનો આધાર અજ્ઞાત હોય તો સર્વરનું લખાણ જાળવે છે. સરખામણી કરીને પસંદ કરવા:

```powershell
python scripts/upload_to_firebase.py --review-conflicts
```

જૂનું સર્વર લખાણ બદલતાં/દૂર કરતાં પહેલાં `.katha-upload-backups/`માં નકલ થાય છે. `.katha-upload-state.json` છેલ્લી સ્વીકારેલી આવૃત્તિની નોંધ રાખે છે. આ ફાઇલો Gitમાં સામેલ થતી નથી.

## વ્યક્તિગત સિંક માટે એક વખતની ગોઠવણી

`firebase.json` હવે Firestore rulesની ફાઇલ પણ દર્શાવે છે. વ્યક્તિગત ડેટા `users/{uid}/studyData/` હેઠળ રહે છે અને માત્ર એ જ ખાતું તેને વાંચી/બદલી શકે છે. પોતાના Firebase project પર rules એક વખત deploy કરો:

```powershell
firebase deploy --only firestore:rules --project REPLACE_WITH_TEST_FIREBASE_PROJECT
```

આ પગલું થયા વગર સ્થાનિક વાંચન, નોંધો અને બેકઅપ ચાલે છે; નવા વ્યક્તિગત cloud sync માટે rules જરૂરી છે. Hostingનો હાલનો workflow આપમેળે Firestore rules deploy કરતો નથી.

## કમ્પ્યુટરમાં અપગ્રેડ લગાવવો

વિગતવાર ગુજરાતી માર્ગદર્શિકા: [docs/UPGRADE_GUIDE_GU.md](docs/UPGRADE_GUIDE_GU.md).

## વિકાસ અને પરીક્ષણ

આ static વેબ એપ છે; ચલાવવા માટે build step અથવા production npm dependencies જરૂરી નથી. Node.js 20.19+ અને Python 3.10+ સાથે development tests:

```sh
npm ci
npm test
```

બ્રાઉઝર પરીક્ષણ માટે:

```sh
npx playwright install chromium
npm run test:browser
```

બ્રાઉઝર fixture ટેસ્ટ production Firebaseને અડતા નથી. પરીક્ષણનો પોતાનો સર્વર, sample ગુજરાતી લખાણ અને mocked network વપરાય છે. `KATHA_CHROMIUM_PATH`થી પહેલેથી ઉપલબ્ધ Chromium આપી શકાય છે.

## ડેટા જાળવણી

એપ અપડેટ થયા પછી auto-save થયેલી અધૂરી નોંધ પાછી મળે છે. “બેકઅપ અને સિંક”માંથી JSON બેકઅપ લઈ અને પૂર્વદર્શન પછી પાછો લાવી શકાય છે. બેકઅપમાં login password/token સામેલ થતા નથી. પુનઃપ્રાપ્તિ હાલની નોંધો કાઢતી નથી; અલગ લખાણ હોય તો અલગ નકલ બનાવે છે. મૂળ કથાના પુનઃપ્રાપ્ત બાકી સુધારા વ્યક્તિગત નોંધ તરીકે મળે છે.

વાંચનસ્થાન અને હાઇલાઇટ લખાણના સંદર્ભથી જોડાય છે. મૂળ લખાણ ઘણું બદલાયું હોય અથવા એકસરખો અવતરણ એકથી વધુ જગ્યાએ હોય તો હાઇલાઇટને ફરી જોડવાનો વિકલ્પ મળે છે.

## Katha V2 — Safe development

This development copy has Firebase test-project placeholders. It must not be deployed to the original `topic-katha` production Firebase project. The old production deploy workflows are intentionally absent. Source snapshot: `081abd545f17690d7924cfa04e13f643942f40a8`.
