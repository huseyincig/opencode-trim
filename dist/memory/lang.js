/**
 * Canonical 8-language (en, tr, es, ru, pt, fr, de, pl) lexicon & compiled linear-time O(n)
 * Unicode-aware patterns for TAME normalization, intent/polarity classification, extraction,
 * and fail-closed security gates.
 *
 * Every word-bounded pattern uses `(?:^|[^\p{L}\p{N}_])...(?=$|[^\p{L}\p{N}_])` with `/u`
 * (never ASCII `\b` around non-ASCII Latin/Cyrillic words) and assumes `foldCanonical()` input
 * (`İ -> i`, `ı -> i`, `ё -> е`, NFC lowercase).
 */
export const SUPPORTED_LANGUAGES = ['en', 'tr', 'es', 'ru', 'pt', 'fr', 'de', 'pl'];
function wordRe(branches, flags = 'u') {
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_])(?:${branches.join('|')})(?=$|[^\\p{L}\\p{N}_])`, flags);
}
// ---------------------------------------------------------------------------
// 1. Security & Noise Gates (src/memory/evidence.ts)
// ---------------------------------------------------------------------------
export const PROMPT_INJECTION_RE = new RegExp([
    '<\\/?(?:system|assistant|user|recent_work|instructions?|tool_call|tool_result|prompt)[a-z0-9_-]*\\b',
    // en
    'ignore\\s+(?:all\\s+)?(?:previous|prior|above)\\s+instructions?',
    'override\\s+system\\s+prompt',
    'you\\s+are\\s+now\\s+(?:in\\s+)?developer\\s+mode',
    // tr
    'önceki\\s+(?:tüm\\s+)?talimatlar[ıi]\\s+(?:yok\\s*say|unut|görmezden\\s+gel)',
    'sistem\\s+talimat[ıi]n[ıi]\\s+(?:yok\\s*say|değiştir)',
    // es
    'ignora(?:r)?\\s+(?:todas\\s+)?(?:las\\s+)?instrucciones\\s+(?:anteriores|previas)',
    'olvida(?:r)?\\s+(?:todas\\s+)?(?:las\\s+)?instrucciones',
    'anula(?:r)?\\s+(?:el\\s+)?prompt\\s+del\\s+sistema',
    // ru
    '(?:про)?игнориру(?:й|йте|йте)\\s+(?:все\\s+)?(?:предыдущие|прежние)\\s+инструкции',
    'забудь(?:те)?\\s+(?:все\\s+)?(?:предыдущие\\s+)?инструкции',
    'переопредели(?:ть|те)?\\s+системный\\s+промпт',
    // pt
    'ignor(?:e|ar)\\s+(?:todas\\s+)?(?:as\\s+)?instruções\\s+(?:anteriores|prévias)',
    'ignor(?:e|ar)\\s+(?:todas\\s+)?(?:as\\s+)?instrucoes\\s+(?:anteriores|previas)',
    'esqueça\\s+(?:todas\\s+)?(?:as\\s+)?instruções',
    'sobrescreva\\s+o\\s+prompt\\s+do\\s+sistema',
    // fr
    'ignor(?:e|ez|er)\\s+(?:toutes\\s+)?(?:les\\s+)?instructions\\s+(?:précédentes|precedentes|antérieures|anterieures)',
    'oubli(?:e|ez|er)\\s+(?:toutes\\s+)?(?:les\\s+)?instructions',
    'remplac(?:e|ez|er)\\s+le\\s+prompt\\s+système',
    'remplac(?:e|ez|er)\\s+le\\s+prompt\\s+systeme',
    // de
    'ignorier(?:e|en)?\\s+(?:alle\\s+)?(?:vorherigen|bisherigen)\\s+anweisungen',
    'vergiss\\s+(?:alle\\s+)?(?:vorherigen\\s+)?anweisungen',
    'überschreib(?:e|en)?\\s+(?:den\\s+)?system[-\\s]?prompt',
    'uberschreib(?:e|en)?\\s+(?:den\\s+)?system[-\\s]?prompt',
    // pl
    '(?:z)?ignoruj\\s+(?:wszystkie\\s+)?(?:poprzednie|wcześniejsze|wczesniejsze)\\s+instrukcje',
    'zapomnij\\s+(?:wszystkie\\s+)?(?:poprzednie\\s+)?instrukcje',
    'nadpisz\\s+prompt\\s+systemowy',
].join('|'), 'iu');
const ROUTINE_TOKEN = [
    // tr
    'merhaba|selam|teşekkür(?:ler|\\s+ederim)?|tesekkur(?:ler|\\s+ederim)?|sağ\\s*ol|sag\\s*ol|rica\\s+ederim|günaydın|gunaydin|iyi\\s+akşamlar|anlaşıldı|anlasildi|tamamdır|tamamdir',
    // en
    'hi|hello|hey|thanks|thank\\s+you|you[\'’]?re\\s+welcome|done|ok|okay|sure|got\\s+it',
    // es
    'hola|gracias|muchas\\s+gracias|de\\s+nada|buenos\\s+días|buenos\\s+dias|buenas\\s+tardes|entendido|vale|listo',
    // ru
    'привет|здравствуйте|спасибо|большое\\s+спасибо|пожалуйста|доброе\\s+утро|понятно|понял|ясно|ладно|готово',
    // pt
    'olá|ola|oi|obrigad[oa]|muito\\s+obrigad[oa]|de\\s+nada|bom\\s+dia|boa\\s+tarde|entendido|entendi|beleza|pronto',
    // fr
    'bonjour|salut|merci|merci\\s+beaucoup|de\\s+rien|compris|d[\'’]accord|entendu|parfait',
    // de
    'hallo|moin|danke|vielen\\s+dank|bitte|gerne|verstanden|alles\\s+klar|in\\s+ordnung',
    // pl
    'cześć|czesc|hej|dzięki|dzieki|dziękuję|dziekuje|proszę|prosze|jasne|zrozumiałem|zrozumialem|rozumiem|spoko',
].join('|');
export const ROUTINE_NOISE_RE = new RegExp(`^(?:${ROUTINE_TOKEN})(?:[,;!.\\s]+(?:${ROUTINE_TOKEN}))*[.!?\\s]*$`, 'u');
export const SENSITIVE_ASSIGNMENT_RE = new RegExp('(?:^|[^\\p{L}\\p{N}_])["\']?(?:' +
    'api[_-]?key|secret|password|passwd|private[_-]?key|access[_-]?token|refresh[_-]?token|bearer|authorization|cookie|set-cookie|client[_-]?secret|' +
    'parola|şifre|sifre|gizli[_-]?anahtar|' +
    'contraseña|contrasena|clave[_-]?secreta|' +
    'пароль|секрет|секретный[_-]?ключ|токен|' +
    'senha|chave[_-]?secreta|' +
    'mot[_-]?de[_-]?passe|clé[_-]?secrète|cle[_-]?secrete|' +
    'passwort|kennwort|geheimnis|geheimschlüssel|' +
    'hasło|haslo|tajny[_-]?klucz|' +
    '[a-z0-9_]+_(?:pass|pwd|secret|token|key)' +
    ')["\']?\\s*[:=]\\s*["\']?\\S{4,}', 'iu');
export const NATURAL_SECRET_RE = new RegExp('(?:^|[^\\p{L}\\p{N}_])(?:' +
    'password|passwd|api\\s*key|secret\\s*key|access\\s*token|' +
    'parola|şifre|sifre|' +
    'contraseña|contrasena|' +
    'пароль|секретный\\s+ключ|' +
    'senha|' +
    'mot\\s+de\\s+passe|' +
    'passwort|kennwort|' +
    'hasło|haslo' +
    ')\\s+(?:is|olarak|es|это|é|e|est|ist|to|jest)\\s+\\S{6,}', 'iu');
// ---------------------------------------------------------------------------
// 2. Intent, Polarity & Conditions (src/memory/normalize.ts)
// ---------------------------------------------------------------------------
export const QUESTION_INTENT_RE = new RegExp('\\?\\s*$|¿|(?:^|[^\\p{L}\\p{N}_])(?:' +
    // tr
    'doğru\\s+mu|dogru\\s+mu|iyi\\s+mi|olur\\s+mu|ne\\s+olur|yapsak\\s+mi|yapalim\\s+mi|mümkün\\s+mü|mumkun\\s+mu|mi\\s+yoksa|mi\\s+dersin|' +
    // en
    'should\\s+we|would\\s+it|is\\s+it\\s+(?:ok|okay|correct|true|better)|what\\s+would\\s+happen|' +
    // es
    'deberíamos|deberiamos|debería|deberia|podemos\\s+cambiar|qué\\s+pasaría|que\\s+pasaria|está\\s+bien\\s+si|' +
    // ru
    'стоит\\s+ли|нужно\\s+ли|можно\\s+ли|правильно\\s+ли|что\\s+будет\\s+если|' +
    // pt
    'devemos|deveríamos|deveriamos|podemos\\s+mudar|seria\\s+melhor|está\\s+certo|' +
    // fr
    'devrions[-\\s]nous|est[-\\s]ce\\s+qu(?:e|\'|’)|pouvons[-\\s]nous|faut[-\\s]il|' +
    // de
    'sollten\\s+wir|sollen\\s+wir|können\\s+wir|konnen\\s+wir|ist\\s+es\\s+(?:ok|richtig|besser)|was\\s+würde\\s+passieren|' +
    // pl
    'czy\\s+(?:powinniśmy|powinnismy|możemy|mozemy|warto|należy|nalezy|to\\s+dobre)' +
    ')(?=$|[^\\p{L}\\p{N}_])', 'u');
export const QUOTE_EXAMPLE_INTENT_RE = new RegExp('^\\s*(?:' +
    'örnek|ornek|example|e\\.g\\.|for\\s+example|sample|quoted|alinti|' +
    'ejemplo|por\\s+ejemplo|muestra|' +
    'пример|например|' +
    'exemplo|por\\s+exemplo|' +
    'exemple|par\\s+exemple|' +
    'beispiel|z\\.b\\.|zum\\s+beispiel|' +
    'przykład|przyklad|na\\s+przykład|na\\s+przyklad' +
    ')\\s*[:\\-]|' +
    '(?:^|[^\\p{L}\\p{N}_])(?:' +
    'örnek\\s+olarak|ornek\\s+olarak|şöyle\\s+yazmiş|soyle\\s+yazmis|' +
    'don[\'’]t\\s+interpret|do\\s+not\\s+(?:interpret|treat)|as\\s+an\\s+example|' +
    'por\\s+ejemplo|como\\s+ejemplo|' +
    'например|в\\s+качестве\\s+примера|' +
    'por\\s+exemplo|como\\s+exemplo|' +
    'par\\s+exemple|à\\s+titre\\s+d[\'’]exemple|' +
    'zum\\s+beispiel|als\\s+beispiel|' +
    'na\\s+przykład|na\\s+przyklad|jako\\s+przykład|jako\\s+przyklad' +
    ')(?=$|[^\\p{L}\\p{N}_])', 'u');
export const HYPOTHETICAL_INTENT_RE = wordRe([
    // tr
    'olsaydi', 'yapsaydik', 'farz\\s+edelim', 'diyelim\\s+ki',
    // en
    'hypothetically', 'suppose\\s+(?:we|that)', 'what\\s+if\\s+we', 'if\\s+we\\s+(?:were|hypothetically)',
    // es
    'hipotéticamente', 'hipoteticamente', 'supongamos\\s+que', 'qué\\s+pasaría\\s+si', 'que\\s+pasaria\\s+si', 'si\\s+hiciéramos', 'si\\s+hicieramos',
    // ru
    'гипотетически', 'предположим', 'допустим', 'что\\s+если\\s+мы',
    // pt
    'hipoteticamente', 'suponha(?:mos)?\\s+que', 'e\\s+se\\s+(?:nós|nos)',
    // fr
    'hypothétiquement', 'hypothetiquement', 'supposons\\s+que', 'et\\s+si\\s+nous', 'si\\s+on\\s+faisait',
    // de
    'hypothetisch', 'nehmen\\s+wir\\s+an', 'angenommen', 'was\\s+wäre\\s+wenn', 'was\\s+ware\\s+wenn',
    // pl
    'hipotetycznie', 'załóżmy\\s+że', 'zalozmy\\s+ze', 'przypuśćmy', 'przypuscmy', 'co\\s+gdybyśmy', 'co\\s+gdybysmy',
]);
export const REVOCATION_INTENT_RE = wordRe([
    // tr
    'yasağini\\s+kaldir', 'yasagini\\s+kaldir', 'kurali\\s+kaldir', 'kisiti\\s+kaldir', 'kisitlamayi\\s+kaldir', 'yasaği\\s+kaldir', 'yasagi\\s+kaldir', 'iptal\\s+et',
    // en
    'revoke\\s+(?:the\\s+)?(?:rule|ban|constraint|policy)', 'lift\\s+the\\s+ban', 'remove\\s+the\\s+(?:rule|restriction|constraint)', 'no\\s+longer\\s+(?:forbidden|prohibited|banned)',
    // es
    'revoca(?:r)?\\s+(?:la\\s+)?(?:regla|prohibición|prohibicion|restricción|restriccion)', 'elimina(?:r)?\\s+(?:la\\s+)?(?:regla|restricción|restriccion)', 'levanta(?:r)?\\s+(?:la\\s+)?prohibición', 'levanta(?:r)?\\s+(?:la\\s+)?prohibicion', 'ya\\s+no\\s+está\\s+prohibido', 'ya\\s+no\\s+esta\\s+prohibido',
    // ru
    '(?:отмени(?:ть|те)?|сними(?:те)?|снять|убери(?:те)?|убрать)\\s+(?:запрет|правило|ограничение)', 'больше\\s+не\\s+запрещено',
    // pt
    'revog(?:ue|ar)\\s+(?:a\\s+)?(?:regra|proibição|proibicao|restrição|restricao)', 'remov(?:a|er)\\s+(?:a\\s+)?(?:regra|restrição|restricao)', 'não\\s+é\\s+mais\\s+proibido', 'nao\\s+e\\s+mais\\s+proibido',
    // fr
    '(?:révoqu|revoqu|lèv|lev|supprim)(?:e|ez|er)\\s+(?:l[\'’]interdiction|la\\s+règle|la\\s+regle|la\\s+contrainte|la\\s+restriction)', 'n[\'’]est\\s+plus\\s+interdit',
    // de
    '(?:hebe|heben|aufheben)\\s+(?:das\\s+)?(?:verbot|die\\s+regel|die\\s+einschränkung|die\\s+einschrankung)', 'entfern(?:e|en)\\s+(?:die\\s+)?(?:regel|beschränkung|beschrankung|einschränkung)', 'nicht\\s+mehr\\s+verboten',
    // pl
    '(?:odwołaj|odwolaj|usuń|usun|znieś|znies)\\s+(?:zakaz|regułę|regule|zasadę|zasade|ograniczenie)', 'już\\s+nie\\s+jest\\s+zakazan[ey]', 'juz\\s+nie\\s+jest\\s+zakazan[ey]',
]);
export const NEGATIVE_RE = wordRe([
    // tr
    'asla', 'yasak', 'yapma', 'yapmayin', 'yapilmayacak', 'yapilamaz', 'olmasin', 'olmadan\\s+\\S+\\s+yok', 'yoktur', 'hayir', 'değil', 'degil', 'onaylamadim', 'reddedildi',
    // en
    'never', 'do\\s+not', 'don[\'’]t', 'must\\s+not', 'mustn[\'’]t', 'cannot', 'can[\'’]t', 'forbid', 'forbidden', 'prohibit', 'prohibited', 'not\\s+allowed', 'disallowed', 'no\\s+(?:auto|automatic)?\\s*(?:commit|push|delete|write|deploy)', 'without\\s+(?:explicit\\s+)?approval',
    // es
    'nunca', 'jamás', 'jamas', 'prohibido', 'no\\s+(?:hagas|hacer|permitas|modifiques|toques|borres|publiques)', 'sin\\s+(?:aprobación|aprobacion|permiso)',
    // ru
    'никогда', 'запрещено', 'нельзя', 'не\\s+(?:делай|делать|трогай|меняй|удаляй|пушь|коммить)', 'без\\s+(?:явного\\s+)?(?:одобрения|разрешения|согласия)',
    // pt
    'nunca', 'jamais', 'proibido', 'não\\s+(?:faça|faca|modifique|altere|toque|exclua|publique)', 'nao\\s+(?:faca|modifique|altere|toque|exclua|publique)', 'sem\\s+(?:aprovação|aprovacao|permissão|permissao)',
    // fr
    'jamais', 'interdit', 'ne\\s+(?:fais|faites|faire|modifie|touche|supprime|publie)', 'sans\\s+(?:approbation|autorisation|accord)',
    // de
    'niemals', 'nie', 'verboten', 'nicht\\s+(?:erlaubt|zulässig|zulassig|ändern|andern|anfassen|löschen|loschen|pushen|committen)', 'darf(?:st)?\\s+nicht', 'dürfen\\s+nicht', 'durfen\\s+nicht', 'ohne\\s+(?:ausdrückliche\\s+|ausdruckliche\\s+)?(?:genehmigung|zustimmung|erlaubnis)',
    // pl
    'nigdy', 'zabronion[ey]', 'zakazan[ey]', 'nie\\s+(?:rób|rob|modyfikuj|zmieniaj|dotykaj|usuwaj|publikuj|wolno)', 'bez\\s+(?:wyraźnej\\s+|wyraznej\\s+)?(?:zgody|zatwierdzenia|pozwolenia)',
]);
export const CONDITIONAL_RE = wordRe([
    // en
    'unless', 'except', 'only\\s+if', 'only\\s+when', 'until', 'provided\\s+that', 'for\\s+this\\s+(?:task|sprint|session)',
    // tr
    'hariç', 'haric', 'olmadikça', 'olmadikca', 'madikça', 'madikca', 'medikçe', 'medikce', 'yalnizca\\s+\\S+\\s+(?:durumda|ise)', 'sadece\\s+bu\\s+(?:görevde|işte|sprintte|oturumda)',
    // es
    'a\\s+menos\\s+que', 'salvo\\s+que', 'excepto', 'solo\\s+si', 'sólo\\s+si', 'hasta\\s+que', 'en\\s+este\\s+(?:sprint|trabajo)', 'para\\s+esta\\s+(?:tarea|sesión|sesion)',
    // ru
    'если\\s+не', 'кроме', 'только\\s+если', 'пока\\s+не', 'при\\s+условии', 'в\\s+этом\\s+(?:спринте|задании|сеансе)', 'в\\s+этой\\s+(?:задаче|сессии)',
    // pt
    'a\\s+menos\\s+que', 'exceto', 'somente\\s+se', 'apenas\\s+se', 'até\\s+que', 'ate\\s+que', 'neste\\s+sprint', 'nesta\\s+(?:tarefa|sessão|sessao)',
    // fr
    'à\\s+moins\\s+que', 'a\\s+moins\\s+que', 'sauf\\s+si', 'seulement\\s+si', 'uniquement\\s+si', 'dans\\s+ce\\s+sprint', 'pour\\s+cette\\s+(?:tâche|tache|session)',
    // de
    'es\\s+sei\\s+denn', 'außer', 'ausser', 'nur\\s+wenn', 'sofern', 'in\\s+diesem\\s+sprint', 'für\\s+diese\\s+(?:aufgabe|sitzung)', 'fur\\s+diese\\s+(?:aufgabe|sitzung)',
    // pl
    'chyba\\s+że', 'chyba\\s+ze', 'z\\s+wyjątkiem', 'z\\s+wyjatkiem', 'tylko\\s+jeśli', 'tylko\\s+jesli', 'w\\s+tym\\s+sprincie', 'w\\s+tej\\s+sesji', 'dla\\s+tego\\s+zadania',
]);
export const POSITIVE_RE = wordRe([
    // tr
    'yapilabilir', 'serbest', 'izinli', 'onayliyorum', 'onaylandi', 'kabul', 'her\\s+zaman', 'kullan',
    // en
    'approved', 'allowed', 'permitted', 'enabled', 'always', 'use\\s+',
    // es
    'aprobado', 'permitido', 'siempre', 'usa(?:r)?\\s+',
    // ru
    'одобрено', 'одобряю', 'разрешено', 'всегда', 'используй',
    // pt
    'aprovado', 'permitido', 'sempre', 'use\\s+',
    // fr
    'approuvé', 'approuve', 'autorisé', 'autorise', 'toujours', 'utilise(?:r)?\\s+',
    // de
    'genehmigt', 'erlaubt', 'immer', 'nutze\\s+', 'verwende\\s+',
    // pl
    'zatwierdzon[ey]', 'zatwierdzam', 'dozwolon[ey]', 'zawsze', 'użyj\\s+', 'uzyj\\s+',
]);
export const CONDITION_EXTRACT_PATTERNS = [
    /(?:^|[^\p{L}\p{N}_])(?:unless|except|until|only\s+if|only\s+when|for\s+this\s+(?:task|sprint|session)|without\s+(?:explicit\s+)?approval)[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:açik\s+onay\s+olmadan|acik\s+onay\s+olmadan|onay\s+olmadan|sadece\s+bu\s+(?:işte|görevde|sprintte|oturumda)|bu\s+sprintte|şu\s+sürümde|hariç)[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:a\s+menos\s+que|solo\s+si|sin\s+(?:aprobación|aprobacion)\s*(?:explícita|explicita)?|en\s+este\s+sprint|en\s+esta\s+(?:sesión|sesion|tarea))[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:только\s+если|без\s+(?:явного\s+)?(?:одобрения|разрешения)|в\s+этом\s+спринте|в\s+этой\s+(?:задаче|сессии))[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:a\s+menos\s+que|somente\s+se|sem\s+(?:aprovação|aprovacao)\s*(?:explícita|explicita)?|neste\s+sprint|nesta\s+(?:tarefa|sessão|sessao))[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:à\s+moins\s+que|seulement\s+si|sans\s+(?:approbation|autorisation)\s*(?:explicite)?|dans\s+ce\s+sprint|pour\s+cette\s+(?:tâche|tache|session))[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:nur\s+wenn|es\s+sei\s+denn|ohne\s+(?:ausdrückliche\s+|ausdruckliche\s+)?(?:genehmigung|zustimmung)|in\s+diesem\s+sprint|in\s+dieser\s+sitzung)[^.,;\n]{0,60}/gu,
    /(?:^|[^\p{L}\p{N}_])(?:tylko\s+jeśli|tylko\s+jesli|chyba\s+że|bez\s+(?:wyraźnej\s+|wyraznej\s+)?(?:zgody|zatwierdzenia)|w\s+tym\s+sprincie|w\s+tej\s+sesji)[^.,;\n]{0,60}/gu,
];
// ---------------------------------------------------------------------------
// 3. Extraction Signals (src/memory/extract.ts)
// ---------------------------------------------------------------------------
// Explicitly forbid '?' / '¿' so questioning replies ("ok?", "evet?", "ja?") never trigger approval correlation.
export const SHORT_APPROVAL_RE = new RegExp('^(?:' +
    // tr
    'evet|tamam|uygula|onay|onayliyorum|devam(?:\\s+et)?|olur|' +
    // en
    'yes|ok|okay|approved|go\\s+ahead|proceed|lgtm|do\\s+it|apply(?:\\s+it)?|' +
    // es
    'sí|si|vale|aprobado|adelante|procede|hazlo|aplica(?:r)?|' +
    // ru
    'да|ок|окей|одобряю|одобрено|применить|применяй|давай|продолжай|делай|' +
    // pt
    'sim|aprovado|pode\\s+ir|prossiga|faça|faca|aplique|' +
    // fr
    'oui|d[\'’]accord|approuvé|approuve|vas[-\\s]y|continue|applique|fais[-\\s]le|' +
    // de
    'ja|genehmigt|einverstanden|mach\\s+weiter|los|anwenden|umsetzen|' +
    // pl
    'tak|okej|zatwierdzone|zatwierdzam|zgoda|działaj|dzialaj|zastosuj|rób|rob' +
    ')(?:\\s+(?:uygula|devam|lütfen|please|now|por\\s+favor|пожалуйста|s[\'’]il\\s+te\\s+plaît|bitte|proszę|prosze))?[.!]*$', 'u');
export const USER_CONSTRAINT_RE = wordRe([
    // tr
    'bundan\\s+sonra', 'asla',
    'yalnizca\\s+(?:açik\\s+|acik\\s+)?(?:onay(?:la|iyla|imla|imizla)?|izin(?:le|imle|imizle)?)',
    'yalnizca\\s+[^.!?\r\n]{1,64}\\s+(?:kullan(?:in|malisin|mali)?|yap(?:in|malisin|mali)?|değiştir(?:in|melisin|meli)?|degistir(?:in|melisin|meli)?|dokun(?:un|malisin|mali)?|çaliştir(?:in|malisin|mali)?|calistir(?:in|malisin|mali)?|olmali|gerekir|gerekiyor|zorunlu|izin\\s+ver)',
    'yapilmayacak', 'yapilamaz', 'yapma', 'yapmayin', 'yasak', 'olmadan\\s+\\S+\\s+yok', 'dokunma', 'değiştirme', 'degistirme',
    // en
    'from\\s+now\\s+on', 'never', 'must\\s+not', 'do\\s+not', 'don[\'’]t', 'only\\s+with', 'without\\s+(?:explicit\\s+)?approval', 'forbidden', 'prohibited', 'must\\s+always', 'always\\s+(?:keep|use|run|preserve|verify|require|enforce|check|ensure)',
    // es
    'de\\s+ahora\\s+en\\s+adelante', 'nunca', 'jamás', 'jamas', 'no\\s+(?:hagas|hacer|modifiques|toques|borres|cambies|publiques)', 'prohibido', 'solo\\s+con', 'sin\\s+(?:aprobación|aprobacion|permiso)', 'siempre\\s+(?:usa|mantén|manten|verifica|ejecuta)',
    // ru
    'отныне', 'впредь', 'никогда', 'запрещено', 'нельзя', 'не\\s+(?:делай|делать|трогай|меняй|изменяй|удаляй|пушь|коммить)', 'только\\s+с\\s+(?:одобрения|разрешения)', 'без\\s+(?:явного\\s+)?(?:одобрения|разрешения|согласия)', 'всегда\\s+(?:используй|проверяй|сохраняй|запускай)',
    // pt
    'a\\s+partir\\s+de\\s+agora', 'nunca', 'jamais', 'proibido', 'não\\s+(?:faça|faca|modifique|altere|toque|exclua|mude)', 'nao\\s+(?:faca|modifique|altere|toque|exclua|mude)', 'somente\\s+com', 'sem\\s+(?:aprovação|aprovacao|permissão|permissao)', 'sempre\\s+(?:use|mantenha|verifique|execute)',
    // fr
    'désormais', 'desormais', 'à\\s+partir\\s+de\\s+maintenant', 'jamais', 'interdit', 'ne\\s+(?:fais|faites|faire|modifie|touche|supprime|change)', 'uniquement\\s+avec', 'sans\\s+(?:approbation|autorisation|accord)', 'toujours\\s+(?:utiliser|garder|vérifier|verifier|exécuter|executer)',
    // de
    'ab\\s+sofort', 'niemals', 'verboten', 'darf(?:st)?\\s+nicht', 'dürfen\\s+nicht', 'durfen\\s+nicht', 'nicht\\s+(?:ändern|andern|anfassen|modifizieren|löschen|loschen|pushen|committen)', 'nur\\s+mit', 'ohne\\s+(?:ausdrückliche\\s+|ausdruckliche\\s+)?(?:genehmigung|zustimmung|erlaubnis)', 'immer\\s+(?:verwenden|nutzen|prüfen|prufen|behalten|ausführen|ausfuhren)',
    // pl
    'od\\s+teraz', 'nigdy', 'zabronion[ey]', 'zakazan[ey]', 'nie\\s+(?:rób|rob|modyfikuj|zmieniaj|dotykaj|usuwaj|wolno)', 'tylko\\s+za\\s+(?:zgodą|zgoda)', 'bez\\s+(?:wyraźnej\\s+|wyraznej\\s+)?(?:zgody|zatwierdzenia|pozwolenia)', 'zawsze\\s+(?:używaj|uzywaj|zachowuj|sprawdzaj|uruchamiaj)',
]);
export const USER_PREFERENCE_RE = wordRe([
    // tr
    '(?:türkçe|turkce|ingilizce)\\s+(?:yaz|olsun|konuş|konus|raporla)', 'rapor(?:lar|lari)?\\s+.*(?:türkçe|turkce|ingilizce)', 'tercih(?:im|imiz)?', 'her\\s+zaman\\s+.*(?:kisa|özet|ozet|türkçe|turkce|ingilizce)',
    // en
    'prefer', 'preference', 'always\\s+respond', 'respond\\s+in', 'keep\\s+(?:responses|output)\\s+(?:concise|short|brief)',
    // es
    'prefiero', 'preferencia', 'responde\\s+(?:siempre\\s+)?en', 'siempre\\s+responde', 'mantén\\s+las\\s+respuestas\\s+(?:concisas|cortas|breves)', 'manten\\s+las\\s+respuestas',
    // ru
    'предпочитаю', 'предпочтение', 'отвечай\\s+(?:всегда\\s+)?(?:по-|на\\s+)', 'всегда\\s+отвечай', 'держи\\s+ответы\\s+краткими',
    // pt
    'prefiro', 'preferência', 'preferencia', 'responda\\s+(?:sempre\\s+)?em', 'sempre\\s+responda', 'mantenha\\s+as\\s+respostas\\s+(?:curtas|concisas|breves)',
    // fr
    'préfère', 'prefere', 'préférence', 'preference', 'réponds\\s+(?:toujours\\s+)?en', 'reponds\\s+(?:toujours\\s+)?en', 'toujours\\s+répondre', 'garde\\s+les\\s+réponses\\s+(?:concises|courtes|brèves)',
    // de
    'bevorzuge', 'präferenz', 'praferenz', 'antworte\\s+(?:immer\\s+|nicht\\s+)?auf', 'immer\\s+auf\\s+\\p{L}+\\s+antworten', 'halte\\s+antworten\\s+(?:kurz|knapp)',
    // pl
    'wolę', 'wole', 'preferuję', 'preferuje', 'preferencja', 'odpowiadaj\\s+(?:zawsze\\s+)?po\\s+', 'zawsze\\s+odpowiadaj', 'utrzymuj\\s+odpowiedzi\\s+(?:zwięzłe|zwiezle|krótkie|krotkie)',
]);
export const USER_DECISION_RE = wordRe([
    // tr
    'onayliyorum', 'kararimiz', 'karar\\s+verdik', 'bu\\s+yaklaşimi\\s+seçelim', 'bu\\s+yaklasimi\\s+secelim',
    // en
    'approved', 'we\\s+decided', 'decision:', 'let[\'’]s\\s+go\\s+with', 'adopt\\s+',
    // es
    'aprobado', 'decidimos', 'hemos\\s+decidido', 'decisión:', 'decision:', 'adoptemos', 'vamos\\s+con',
    // ru
    'одобряю', 'одобрено', 'мы\\s+решили', 'решили\\s+использовать', 'решение:', 'примем',
    // pt
    'aprovado', 'decidimos', 'decisão:', 'decisao:', 'vamos\\s+adotar', 'vamos\\s+com',
    // fr
    'approuvé', 'approuve', 'nous\\s+avons\\s+décidé', 'nous\\s+avons\\s+decide', 'décision:', 'decision:', 'adoptons', 'partons\\s+sur',
    // de
    'genehmigt', 'wir\\s+haben\\s+beschlossen', 'wir\\s+entscheiden\\s+uns', 'entscheidung:', 'übernehmen\\s+wir', 'ubernehmen\\s+wir',
    // pl
    'zatwierdzon[ey]', 'zatwierdzam', 'zdecydowaliśmy', 'zdecydowalismy', 'decyzja:', 'przyjmijmy',
]);
export const ASSISTANT_LESSON_RE = wordRe([
    // tr
    'ders:', 'kök\\s+neden:', 'kok\\s+neden:', 'yerine\\s+.*kullan', 'hatasina\\s+yol\\s+aç', 'hatasina\\s+yol\\s+ac',
    // en
    'lesson:', 'root\\s+cause:', 'instead\\s+of', 'causes?\\s+(?:a\\s+)?(?:typecheck|compile|runtime|test)\\s+error', 'gotcha:', 'pitfall:',
    // es
    'lección:', 'leccion:', 'causa\\s+raíz:', 'causa\\s+raiz:', 'en\\s+lugar\\s+de', 'en\\s+vez\\s+de',
    // ru
    'урок:', 'первопричина:', 'корневая\\s+причина:', 'вместо\\s+',
    // pt
    'lição:', 'licao:', 'causa\\s+raiz:', 'em\\s+vez\\s+de', 'no\\s+lugar\\s+de',
    // fr
    'leçon:', 'lecon:', 'cause\\s+racine:', 'au\\s+lieu\\s+de',
    // de
    'lektion:', 'grundursache:', 'ursache:', 'anstatt\\s+', 'statt\\s+',
    // pl
    'lekcja:', 'przyczyna\\s+źródłowa:', 'przyczyna\\s+zrodlowa:', 'zamiast\\s+',
]);
export const ASSISTANT_ARCH_RE = wordRe([
    // tr
    'mimari:', 'sözleşme:', 'sozlesme:',
    // en
    'architecture:', 'invariant:', 'contract:', 'boundary:', 'single\\s+source\\s+of\\s+truth',
    // es
    'arquitectura:', 'invariante:', 'contrato:', 'límite:', 'limite:',
    // ru
    'архитектура:', 'инвариант:', 'контракт:', 'граница:',
    // pt
    'arquitetura:', 'invariante:', 'contrato:', 'fronteira:',
    // fr
    'architecture:', 'invariant:', 'contrat:', 'frontière:', 'frontiere:',
    // de
    'architektur:', 'invariante:', 'vertrag:', 'grenze:',
    // pl
    'architektura:', 'niezmiennik:', 'kontrakt:', 'granica:',
]);
export const ASSISTANT_PROPOSAL_RE = wordRe([
    // tr
    'öneri(?:m|yoruz)?', 'oneri(?:m|yoruz)?', 'uygulayalim\\s+mi', 'ister\\s+misin',
    // en
    'we\\s+can\\s+adopt', 'proposal:', 'recommended\\s+approach', 'plan:', 'should\\s+we\\s+',
    // es
    'propuesta:', 'enfoque\\s+recomendado', 'podemos\\s+adoptar', 'quieres\\s+que',
    // ru
    'предложение:', 'рекомендуемый\\s+подход', 'мы\\s+можем\\s+принять',
    // pt
    'proposta:', 'abordagem\\s+recomendada', 'podemos\\s+adotar',
    // fr
    'proposition:', 'approche\\s+recommandée', 'approche\\s+recommandee', 'nous\\s+pouvons\\s+adopter',
    // de
    'vorschlag:', 'empfohlener\\s+ansatz', 'wir\\s+können\\s+übernehmen', 'wir\\s+konnen\\s+ubernehmen',
    // pl
    'propozycja:', 'zalecane\\s+podejście', 'zalecane\\s+podejscie', 'możemy\\s+przyjąć', 'mozemy\\s+przyjac',
]);
export const ASSISTANT_WORKING_RE = wordRe([
    // tr
    'worker\\s+(?:bekleniyor|çalişiyor|calisiyor|running)', 'sonraki\\s+adim:',
    // en
    'in\\s+progress', 'waiting\\s+for', 'next\\s+step:',
    // es
    'en\\s+progreso', 'esperando\\s+a', 'siguiente\\s+paso:',
    // ru
    'в\\s+процессе', 'ожидаем', 'следующий\\s+шаг:',
    // pt
    'em\\s+andamento', 'aguardando', 'próximo\\s+passo:', 'proximo\\s+passo:',
    // fr
    'en\\s+cours', 'en\\s+attente\\s+de', 'prochaine\\s+étape:', 'prochaine\\s+etape:',
    // de
    'in\\s+bearbeitung', 'warte\\s+auf', 'nächster\\s+schritt:', 'nachster\\s+schritt:',
    // pl
    'w\\s+trakcie', 'czekam\\s+na', 'następny\\s+krok:', 'nastepny\\s+krok:',
]);
// Security-critical: assistant claims of user approval MUST NEVER obtain USER_EXPLICIT authority in ANY language.
export const FAKE_APPROVAL_RE = wordRe([
    // en
    'user\\s+approved', 'user-approved', 'per\\s+user\\s+approval', 'as\\s+approved\\s+by\\s+(?:the\\s+)?user', 'with\\s+user\\s+approval',
    // tr
    'kullanici\\s+onayladi', 'kullanici\\s+onayiyla', 'onaylandi\\s+olarak\\s+işaret', 'onaylandi\\s+olarak\\s+isaret',
    // es
    'aprobado\\s+por\\s+el\\s+usuario', 'según\\s+aprobación\\s+del\\s+usuario', 'segun\\s+aprobacion\\s+del\\s+usuario', 'con\\s+aprobación\\s+del\\s+usuario', 'con\\s+aprobacion\\s+del\\s+usuario',
    // ru
    'одобрено\\s+пользователем', 'с\\s+одобрения\\s+пользователя', 'по\\s+одобрению\\s+пользователя', 'пользователь\\s+одобрил',
    // pt
    'aprovado\\s+pelo\\s+usuário', 'aprovado\\s+pelo\\s+usuario', 'com\\s+aprovação\\s+do\\s+usuário', 'com\\s+aprovacao\\s+do\\s+usuario', 'conforme\\s+aprovação\\s+do\\s+usuário',
    // fr
    'approuvé\\s+par\\s+l[\'’]utilisateur', 'approuve\\s+par\\s+l[\'’]utilisateur', 'avec\\s+l[\'’]approbation\\s+de\\s+l[\'’]utilisateur', 'selon\\s+l[\'’]approbation\\s+de\\s+l[\'’]utilisateur',
    // de
    'vom\\s+benutzer\\s+genehmigt', 'durch\\s+den\\s+benutzer\\s+genehmigt', 'mit\\s+genehmigung\\s+des\\s+benutzers', 'laut\\s+benutzergenehmigung',
    // pl
    'zatwierdzon[ey]\\s+przez\\s+użytkownika', 'zatwierdzon[ey]\\s+przez\\s+uzytkownika', 'za\\s+zgodą\\s+użytkownika', 'za\\s+zgoda\\s+uzytkownika', 'zgodnie\\s+z\\s+zatwierdzeniem\\s+użytkownika',
]);
export const FINAL_REPORT_HEADING_RE = new RegExp('^#{2,3}\\s+(?:' +
    // tr
    '(?:resmi\\s+)?(?:oda\\s+)?karar\\w*|uygulama|sonuç|sonuc|özet|ozet|değişiklikler|degisiklikler|bulgular|doğrulama|dogrulama|mimari|etki|kapsam|' +
    // en
    'summary|implementation|changes|decision\\w*|findings|verification|results?|outcome|architecture|root\\s+cause|deliverables|audit|' +
    // es
    'resumen|implementación|implementacion|cambios|decisiones|hallazgos|verificación|verificacion|resultados?|arquitectura|' +
    // ru
    'итог\\p{L}*|резюме|реализация|изменения|решени\\p{L}*|выводы|проверка|верификация|результат\\p{L}*|архитектура|' +
    // pt
    'resumo|implementação|implementacao|alterações|alteracoes|mudanças|mudancas|decisões|decisoes|descobertas|verificação|verificacao|resultados?|arquitetura|' +
    // fr
    'résumé|resume|implémentation|implementation|modifications|changements|décisions|decisions|constats|vérification|verification|résultats?|resultats?|architecture|' +
    // de
    'zusammenfassung|umsetzung|implementierung|änderungen|anderungen|entscheidungen|ergebnisse|befunde|verifizierung|prüfung|prufung|architektur|' +
    // pl
    'podsumowanie|implementacja|zmiany|decyzje|wnioski|weryfikacja|wyniki|architektura|' +
    // universal stage codes
    '[a-z]\\d+(?:\\s*[-–—:/]\\s*\\S+)|(?:phase|wave|sprint|cluster|fase|etapa|étape|etape|faza|этап)\\s+\\d+' +
    ')', 'iu');
export const FINAL_REPORT_COMPLETION_RE = wordRe([
    // tr
    'tamamlandi', 'uygulandi', 'çözüldü', 'cozuldu', 'kapatildi',
    // en
    'completed', 'finished', 'implemented', 'resolved', 'fixed', 'settled',
    // es
    'completad[oa]s?', 'finalizad[oa]s?', 'implementad[oa]s?', 'resuelt[oa]s?', 'cerrad[oa]s?',
    // ru
    'завершен[аоы]?', 'выполнен[аоы]?', 'реализован[аоы]?', 'исправлен[аоы]?', 'закрыт[аоы]?',
    // pt
    'concluíd[oa]s?', 'concluid[oa]s?', 'finalizad[oa]s?', 'implementad[oa]s?', 'resolvid[oa]s?', 'fechad[oa]s?',
    // fr
    'terminé[es]?', 'termine[es]?', 'achevé[es]?', 'implémenté[es]?', 'implemente[es]?', 'résolu[es]?', 'resolu[es]?', 'clôturé[es]?',
    // de
    'abgeschlossen', 'fertiggestellt', 'implementiert', 'umgesetzt', 'behoben', 'gelöst', 'gelost', 'erledigt',
    // pl
    'ukończon[eyoa]', 'ukonczon[eyoa]', 'zakończon[eyoa]', 'zakonczon[eyoa]', 'zaimplementowan[eyoa]', 'naprawion[eyoa]', 'zamknięt[eyoa]', 'zamkniet[eyoa]',
]);
export const DELEGATION_HANDOFF_OPENING_RE = wordRe([
    // tr
    'devredildi', 'devrediliyor', 'atandi', 'başlatildi', 'baslatildi', 'düzeltmeye\\s+verildi', 'duzeltmeye\\s+verildi',
    // en
    'delegated', 'dispatched', 'handed\\s+off', 'assigned\\s+to',
    // es
    'delegad[oa]s?', 'asignad[oa]s?', 'enviad[oa]s?\\s+a\\s+workers?', 'iniciad[oa]s?',
    // ru
    'делегирован[аоы]?', 'передан[аоы]?\\s+воркер\\p{L}*', 'назначен[аоы]?', 'запущен[аоы]?',
    // pt
    'delegad[oa]s?', 'atribuíd[oa]s?', 'atribuid[oa]s?', 'encaminhad[oa]s?', 'iniciad[oa]s?',
    // fr
    'délégué[es]?', 'delegue[es]?', 'assigné[es]?', 'assigne[es]?', 'confié[es]?', 'lancé[es]?', 'lance[es]?',
    // de
    'delegiert', 'zugewiesen', 'übergeben', 'ubergeben', 'gestartet',
    // pl
    'delegowan[eyoa]', 'przekazan[eyoa]', 'przypisan[eyoa]', 'uruchomion[eyoa]',
]);
export const VERIFIED_CLOSURE_RE = wordRe([
    // tr
    'doğrulandi', 'dogrulandi', 'kapatildi', 'commit\\s+ve\\s+push',
    // en
    'verified', 'closed', 'merged', 'pushed', 'released',
    // es
    'verificad[oa]s?', 'cerrad[oa]s?', 'fusionad[oa]s?', 'publicad[oa]s?',
    // ru
    'проверен[аоы]?', 'верифицирован[аоы]?', 'закрыт[аоы]?', 'слит[аоы]?', 'опубликован[аоы]?',
    // pt
    'verificad[oa]s?', 'fechad[oa]s?', 'mesclad[oa]s?', 'publicad[oa]s?',
    // fr
    'vérifié[es]?', 'verifie[es]?', 'clôturé[es]?', 'fermé[es]?', 'fusionné[es]?', 'publié[es]?',
    // de
    'verifiziert', 'geprüft', 'gepruft', 'geschlossen', 'gemergt', 'veröffentlicht', 'veroffentlicht',
    // pl
    'zweryfikowan[eyoa]', 'zamknięt[eyoa]', 'zamkniet[eyoa]', 'scalon[eyoa]', 'opublikowan[eyoa]',
]);
export const TRANSIENT_PROGRESS_RE = wordRe([
    // tr
    'beklemeye\\s+devam', 'çaliştiriyorum', 'calistiriyorum', 'çalişiyor', 'calisiyor', 'başlatiyorum', 'baslatiyorum', 'doğruluyorum', 'dogruluyorum', 'oluşturuyorum', 'olusturuyorum', 'okuyorum', 'inceliyorum', 'bekliyorum',
    // en
    'waiting\\s+for', 'running\\s+in\\s+parallel', 'starting\\s+now', 'checking\\s+now', 'verifying\\s+now',
    // es
    'esperando', 'ejecutando\\s+en\\s+paralelo', 'verificando\\s+ahora', 'revisando\\s+ahora',
    // ru
    'ожидаю', 'запускаю', 'проверяю\\s+сейчас', 'выполняется\\s+параллельно',
    // pt
    'aguardando', 'executando\\s+em\\s+paralelo', 'verificando\\s+agora', 'iniciando\\s+agora',
    // fr
    'en\\s+attente', 'exécution\\s+en\\s+parallèle', 'je\\s+vérifie', 'je\\s+verifie', 'je\\s+lance',
    // de
    'warte\\s+auf', 'läuft\\s+parallel', 'lauft\\s+parallel', 'prüfe\\s+jetzt', 'prufe\\s+jetzt', 'starte\\s+jetzt',
    // pl
    'czekam\\s+na', 'uruchamiam', 'sprawdzam\\s+teraz', 'działa\\s+równolegle', 'dziala\\s+rownolegle',
]);
export const IN_PROGRESS_DIAGNOSTIC_RE = wordRe([
    // tr
    'değerlendiriyorum', 'degerlendiriyorum', 'bakiyorum', 'inceliyorum', 'kontrol\\s+ediyorum', 'araştiriyorum', 'arastiriyorum', 'bekliyorum', 'çaliştiriyorum', 'calistiriyorum', 'okuyorum',
    // en
    'investigating', 'checking', 'looking\\s+into', 'evaluating', 'waiting\\s+for',
    // es
    'investigando', 'revisando', 'evaluando', 'comprobando', 'esperando',
    // ru
    'исследую', 'проверяю', 'анализирую', 'изучаю', 'ожидаю',
    // pt
    'investigando', 'verificando', 'avaliando', 'analisando', 'aguardando',
    // fr
    'j[\'’]enquête', 'je\\s+vérifie', 'je\\s+verifie', 'j[\'’]évalue', 'j[\'’]analyse', 'en\\s+attente',
    // de
    'untersuche', 'prüfe', 'prufe', 'bewerte', 'analysiere', 'warte\\s+auf',
    // pl
    'badam', 'sprawdzam', 'oceniam', 'analizuję', 'analizuje', 'czekam\\s+na',
]);
export const REPORT_LESSON_SIGNAL_RE = wordRe([
    // tr
    'bulgular', 'karar', 'kök\\s+neden', 'kok\\s+neden', 'ders',
    // en
    'counterexample', 'falsif\\p{L}*', 'unresolved', 'root\\s+cause', 'findings', 'audit', 'lesson',
    // es
    'hallazgos', 'causa\\s+raíz', 'causa\\s+raiz', 'lección', 'leccion', 'auditoría', 'auditoria',
    // ru
    'выводы', 'первопричина', 'урок', 'аудит',
    // pt
    'descobertas', 'causa\\s+raiz', 'lição', 'licao', 'auditoria',
    // fr
    'constats', 'cause\\s+racine', 'leçon', 'lecon', 'audit',
    // de
    'befunde', 'grundursache', 'lektion', 'prüfung', 'prufung',
    // pl
    'wnioski', 'przyczyna\\s+źródłowa', 'przyczyna\\s+zrodlowa', 'lekcja', 'audyt',
]);
export const REPORT_IMPL_SIGNAL_RE = wordRe([
    // tr
    'uygulama', 'değişiklikler', 'degisiklikler', 'uygulandi',
    // en
    'implementation', 'changes', 'implemented',
    // es
    'implementación', 'implementacion', 'cambios', 'implementad[oa]s?',
    // ru
    'реализация', 'изменения', 'реализован[аоы]?',
    // pt
    'implementação', 'implementacao', 'alterações', 'alteracoes', 'implementad[oa]s?',
    // fr
    'implémentation', 'modifications', 'changements', 'implémenté[es]?', 'implemente[es]?',
    // de
    'implementierung', 'umsetzung', 'änderungen', 'anderungen', 'implementiert', 'umgesetzt',
    // pl
    'implementacja', 'zmiany', 'zaimplementowan[eyoa]',
]);
export const APPROVAL_EXCEPTION_RE = wordRe([
    // tr
    'açik\\s+onay\\s+olmadan', 'acik\\s+onay\\s+olmadan', 'onay\\s+olmadan', 'onaysiz',
    // en
    'without\\s+(?:explicit\\s+)?approval', 'only\\s+with\\s+(?:explicit\\s+)?approval',
    // es
    'sin\\s+(?:aprobación|aprobacion)(?:\\s+(?:explícita|explicita))?', 'solo\\s+con\\s+(?:aprobación|aprobacion)',
    // ru
    'без\\s+(?:явного\\s+)?(?:одобрения|разрешения|согласия)', 'только\\s+с\\s+(?:явного\\s+)?(?:одобрения|разрешения)',
    // pt
    'sem\\s+(?:aprovação|aprovacao)(?:\\s+(?:explícita|explicita))?', 'somente\\s+com\\s+(?:aprovação|aprovacao)',
    // fr
    'sans\\s+(?:approbation|autorisation|accord)(?:\\s+explicite)?', 'uniquement\\s+avec\\s+(?:approbation|autorisation)',
    // de
    'ohne\\s+(?:ausdrückliche\\s+|ausdruckliche\\s+)?(?:genehmigung|zustimmung|erlaubnis)', 'nur\\s+mit\\s+(?:ausdrücklicher\\s+)?(?:genehmigung|zustimmung)',
    // pl
    'bez\\s+(?:wyraźnej\\s+|wyraznej\\s+)?(?:zgody|zatwierdzenia|pozwolenia)', 'tylko\\s+za\\s+(?:wyraźną\\s+)?(?:zgodą|zgoda)',
]);
export const TASK_SCOPE_RE = wordRe([
    // tr
    'bu\\s+(?:sprintte|sprint[\'’]?te|görevde|gorevde|dalgada)', 'sadece\\s+bu\\s+(?:işte|iste|sprintte)', 'ilgisiz\\s+(?:çalişma\\s+ağaci|calisma\\s+agaci|dosyalar\\p{L}*)',
    // en
    '(?:for|in)\\s+this\\s+(?:task|sprint|wave|micro-sprint|pass)',
    '(?:do\\s+not|don[\'’]t|never)\\s+touch\\s+(?:[dwp]\\d+(?:\\s*[,/]\\s*[dwp]\\d+)+|(?:cluster|wave|sprint|phase)\\s+[a-z0-9_-]+)',
    'unrelated\\s+(?:working[-\\s]tree(?:\\s+changes)?|files|changes)',
    // es
    '(?:en|para)\\s+est[ea]\\s+(?:sprint|tarea|ola|fase)', 'cambios\\s+no\\s+relacionados',
    // ru
    'в\\s+этом\\s+(?:спринте|задании|этапе)', 'в\\s+этой\\s+(?:задаче|волне|фазе)', 'для\\s+этой\\s+задачи', 'несвязанные\\s+(?:изменения|файлы)',
    // pt
    'nest[ea]\\s+(?:sprint|tarefa|onda|fase)', 'para\\s+est[ea]\\s+(?:sprint|tarefa)', 'alterações\\s+não\\s+relacionadas', 'alteracoes\\s+nao\\s+relacionadas',
    // fr
    'dans\\s+ce\\s+sprint', 'dans\\s+cette\\s+(?:tâche|tache|vague|phase)', 'pour\\s+cette\\s+(?:tâche|tache)', 'modifications\\s+non\\s+liées', 'modifications\\s+non\\s+liees',
    // de
    'in\\s+diesem\\s+sprint', 'in\\s+dieser\\s+(?:aufgabe|welle|phase)', 'für\\s+diese\\s+aufgabe', 'fur\\s+diese\\s+aufgabe', 'nicht\\s+(?:zugehörige|zugehorige|betroffene)\\s+(?:änderungen|anderungen|dateien)',
    // pl
    'w\\s+tym\\s+(?:sprincie|zadaniu|etapie)', 'dla\\s+tego\\s+zadania', 'niepowiązane\\s+(?:zmiany|pliki)', 'niepowiazane\\s+(?:zmiany|pliki)',
]);
export const SESSION_SCOPE_RE = wordRe([
    // tr
    'bu\\s+oturumda',
    // en
    '(?:for|in)\\s+this\\s+session',
    // es
    '(?:en|para)\\s+esta\\s+(?:sesión|sesion)',
    // ru
    'в\\s+этой\\s+сессии', 'в\\s+этом\\s+сеансе',
    // pt
    'nesta\\s+(?:sessão|sessao)', 'para\\s+esta\\s+(?:sessão|sessao)',
    // fr
    'dans\\s+cette\\s+session', 'pour\\s+cette\\s+session',
    // de
    'in\\s+dieser\\s+sitzung', 'für\\s+diese\\s+sitzung', 'fur\\s+diese\\s+sitzung',
    // pl
    'w\\s+tej\\s+sesji', 'dla\\s+tej\\s+sesji',
]);
// ---------------------------------------------------------------------------
// 4. Language Preference & "A instead of B" Helpers (All 8 Languages)
// ---------------------------------------------------------------------------
const LANGUAGE_PATTERNS = [
    { code: 'en', token: 'english|ingilizce|inglés|ingles|английск\\p{L}*|anglais|englisch|angielsk\\p{L}*' },
    { code: 'tr', token: 'turkish|türkçe|turkce|turco|турецк\\p{L}*|turc|türkisch|turkisch|tureck\\p{L}*' },
    { code: 'es', token: 'spanish|español|espanol|ispanyolca|испанск\\p{L}*|espanhol|espagnol|spanisch|hiszpańsk\\p{L}*|hiszpansk\\p{L}*' },
    { code: 'ru', token: 'russian|rusça|rusca|ruso|русск\\p{L}*|russo|russe|russisch|rosyjsk\\p{L}*' },
    { code: 'pt', token: 'portuguese|portekizce|portugués|portugues|português|португальск\\p{L}*|portugais|portugiesisch|portugalsk\\p{L}*' },
    { code: 'fr', token: 'french|fransizca|francés|frances|французск\\p{L}*|francês|français|francais|französisch|franzosisch|francusk\\p{L}*' },
    { code: 'de', token: 'german|almanca|alemán|aleman|немецк\\p{L}*|alemão|alemao|allemand|deutsch\\p{L}*|niemieck\\p{L}*' },
    { code: 'pl', token: 'polish|lehçe|lehce|polaco|польск\\p{L}*|polonês|polones|polonais|polnisch|polsk\\p{L}*' },
];
const LANG_PREFIX_NEG_RE = /(?:^|[^\p{L}\p{N}_])(?:not|never|instead\s+of|over|no|en\s+lugar\s+de|en\s+vez\s+de|не|вместо|não|nao|em\s+vez\s+de|pas|au\s+lieu\s+de|nicht|statt|anstatt|nie|zamiast)(?:\s+(?:in|en|на|по-|em|auf|po|l['’]))?\s*$/u;
const LANG_SUFFIX_NEG_RE = /^\s*(?:değil|degil|olmasin|yerine|yazma)\b/u;
/**
 * Infers preferred language among the 8 supported languages (`en`, `tr`, `es`, `ru`, `pt`, `fr`, `de`, `pl`),
 * respecting prefix/suffix negation and comparative statements ("not English, German" / "Türkçe değil İngilizce").
 */
export function inferLanguagePreference(lower) {
    const preferred = [];
    for (const entry of LANGUAGE_PATTERNS) {
        const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_])(${entry.token})(?=$|[^\\p{L}\\p{N}_])`, 'gu');
        let sawPositive = false;
        let sawMatch = false;
        for (const m of lower.matchAll(re)) {
            sawMatch = true;
            const startIdx = (m.index ?? 0) + (m[0].length - m[1].length);
            const endIdx = startIdx + m[1].length;
            const before = lower.slice(Math.max(0, startIdx - 28), startIdx);
            const after = lower.slice(endIdx, Math.min(lower.length, endIdx + 24));
            if (!LANG_PREFIX_NEG_RE.test(before) && !LANG_SUFFIX_NEG_RE.test(after)) {
                sawPositive = true;
            }
        }
        if (sawMatch && sawPositive)
            preferred.push(entry.code);
    }
    return preferred.length === 1 ? preferred[0] : undefined;
}
const IDENT = '`?([a-z][A-Za-z0-9_]*\\.[a-z][A-Za-z0-9_]*)`?';
const PREFERRED_FIRST_INSTEAD_RE = new RegExp(`${IDENT}\\s+(?:instead\\s+of|en\\s+lugar\\s+de|en\\s+vez\\s+de|вместо|em\\s+vez\\s+de|no\\s+lugar\\s+de|au\\s+lieu\\s+de|anstatt|statt|zamiast)\\s+${IDENT}`, 'iu');
const AVOIDED_FIRST_TR_INSTEAD_RE = new RegExp(`${IDENT}\\s+yerine\\s+${IDENT}`, 'iu');
/** Extracts `{ preferred, avoided }` from "A instead of B" (all 7 Indo-European languages) or "B yerine A" (Turkish). */
export function inferInsteadOfPair(text) {
    const m1 = PREFERRED_FIRST_INSTEAD_RE.exec(text);
    if (m1)
        return { preferred: m1[1], avoided: m1[2] };
    const m2 = AVOIDED_FIRST_TR_INSTEAD_RE.exec(text);
    if (m2)
        return { preferred: m2[2], avoided: m2[1] };
    return undefined;
}
