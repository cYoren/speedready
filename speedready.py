#!/usr/bin/env python3
"""Speedready: pacer + RSVP reader for epub/txt, built for language learners. GTK4 / libadwaita.

space play/pause · ←/→ ±10 words · PageUp/PageDown ±page · ↑/↓ speed (shift: coarse) · [ ] chunk size · M mode · R replay sentence
click a word = continue from there · double-click = dictionary popup (flow resumes when you close it) · right-click = mark unknown
D define current word · P speak from here to the end of the sentence (again = stop) · A read-along (speech drives the pace) · C chapters · F11 fullscreen · S settings · O open · L library
drag epub/txt files onto the window to add them to the library
Lookups are appended to ~/.config/speedready/vocab.tsv, importable into Anki as-is. Unknown words live in unknown.txt (one lemma per line).
Beginner mode (settings): a gloss in your mother tongue sits above each word; tap the gloss to mark the word learned.
"""
import bisect,hashlib,html,json,locale,os,re,shutil,sqlite3,subprocess,sys,threading,time,unicodedata,urllib.error,urllib.parse,urllib.request,uuid,wave,zipfile,posixpath
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree as ET
from reading import lang_code,tokenize,rtl,decode_text
import bookcatalog
import gi;gi.require_version('Gtk','4.0');gi.require_version('Adw','1');gi.require_version('PangoCairo','1.0')
from gi.repository import Gtk,Adw,Gdk,Gio,GLib,Pango,PangoCairo
try:import simplemma
except ImportError:simplemma=None
try:from coreglosses import core   # hand-checked glosses for each language's commonest words
except ImportError:core=lambda src,tgt:{}
try:import gender   # German noun genders; lives next to this file, and so does its data
except ImportError:gender=None
try:import posthog   # anonymous usage events (posthog.py); the whole of it, with its own off switch
except ImportError:posthog=None

APP_ID=os.environ.get('SPEEDREADY_APP_ID','io.github.cyoren.speedready');VERSION='1.0.5'
DIR=Path.home()/'.config/speedready';DIR.mkdir(parents=True,exist_ok=True)
CFG_FILE,POS_FILE,VOCAB,CACHE,UNKNOWN,BOOKMARKS=DIR/'config.json',DIR/'positions.json',DIR/'vocab.tsv',DIR/'dict-cache.json',DIR/'unknown.txt',DIR/'bookmarks.json'
VOICES=Path.home()/'.cache/speedready/voices';PACKS=Path.home()/'.cache/speedready/packs'
PACK_URL='https://github.com/cYoren/speedready/releases/download/packs/gloss-{src}-{tgt}.sqlite'
DEFAULTS={  # change in-app (S) or edit ~/.config/speedready/config.json
 'mode':'pacer',                    # pacer = highlight sweeps through the text · rsvp = one flash at a time
 'wpm':300,'chunk':1,               # words per step
 'font_text':'Inter','text_size':19,'font_word':'JetBrainsMono Nerd Font','word_size':64,
 'bg':'#101012','fg':'#e8e6e3','dim':'#5c5c60','pivot':'#ff5252','highlight':'#2f5d45','panel':'#18181b','accent':'#ff5252','unknown':'#e0a030',
 'sentence_pause':2.5,'comma_pause':1.5,'paragraph_pause':3.0,'long_word_len':10,'long_word_pause':1.3,'unknown_pause':1.8,
 'follow_margin':0.3,'dim_read':True,'hide_bars_when_playing':True,'pivot_guides':True,'page_words':300,'context_words':40,
 'dict_langs':'en,duden',           # sources in order: a wiktionary language code or 'duden' (German only). Wikimedia rate-limits bursts, so keep it short
 'web_dicts':'de=https://www.duden.de/rechtschreibung/{word}, *=https://{lang}.wiktionary.org/wiki/{word}',  # lang=url, * = fallback
 'tts_voices':'de=de_DE-thorsten-medium, en=en_US-lessac-medium, fr=fr_FR-siwis-medium, es=es_ES-davefx-medium, it=it_IT-riccardo-x_low, pt=pt_PT-tugão-medium, nl=nl_NL-ronnie-medium, pl=pl_PL-gosia-medium, ru=ru_RU-irina-medium, sv=sv_SE-nst-medium',  # piper voices, downloaded on first use
 'tts_speed':1.0,'txt_lang':'','save_vocab':True,
 'beginner':False,'native_lang':'en','ui_lang':'en','onboarded':False,'translate_provider':'deepl',
 'gloss_threshold':0,'gloss':'#8ab4f8',
 'noun_gender':True,'masculine':'#6ea8ff','feminine':'#ff7a85','neuter':'#6fd08c',   # German books only: nouns colored by gender (der / die / das)  # beginner mode: mother-tongue gloss above every word you haven't learned yet (offline pack, downloaded once)
 'analytics':True,                  # anonymous usage events; off sends nothing and deletes the anonymous id (Settings → Privacy)
}
RANGES={'wpm':(50,1500,5),'chunk':(1,8,1),'text_size':(8,60,1),'word_size':(16,160,2),'long_word_len':(4,30,1),'page_words':(50,2000,50),'context_words':(10,200,10),'follow_margin':(0.0,0.49,0.05),'tts_speed':(0.5,2.0,0.05),'gloss_threshold':(0,5000,100)}
BOOK_PREFS=('wpm','chunk','mode','beginner')
SECTION={'de':'German','en':'English','fr':'French','es':'Spanish','it':'Italian','pt':'Portuguese','nl':'Dutch','ru':'Russian','sv':'Swedish','pl':'Polish'}
LANGUAGES=(('en','English'),('pt','Português (Brasil)'),('es','Español'),('de','Deutsch'),('fr','Français'),('it','Italiano'),('nl','Nederlands'),('pl','Polski'),('ru','Русский'),('sv','Svenska'))
# High-frequency grammar words are where a context-free dictionary most often teaches the wrong thing.
# Pair-specific overrides stay small and explicit; every other word still comes from the language pack.
GLOSS_OVERRIDES={('de','pt'):{
 # Curated core vocabulary. Wiktionary's tables are thin on function words and pick the wrong homograph
 # for many common ones ('wollen' -> "de lã", 'ist' -> "seu"), so the words a beginner meets constantly
 # are spelled out here. (gloss, lemma): the lemma is what "learned" marks. Keep glosses short, they sit above the word.
 # --- articles and contractions
 'der':('o','der'),'die':('a; os/as','der'),'das':('o; isso','der'),'den':('o','der'),'dem':('ao; no','der'),'des':('do','der'),
 'ein':('um','ein'),'eine':('uma','ein'),'einen':('um','ein'),'einem':('a um; num','ein'),'einer':('uma; de uma','ein'),'eines':('de um','ein'),
 'im':('no; na','in'),'ins':('para o; para a','in'),'am':('no; na','an'),'ans':('ao; à','an'),'zum':('ao; para o','zu'),'zur':('à; para a','zu'),
 'vom':('do; da','von'),'beim':('no; ao','bei'),'aufs':('sobre o; no','auf'),'durchs':('pelo; pela','durch'),
 # --- pronouns
 'ich':('eu','ich'),'du':('você','du'),'er':('ele','er'),'sie':('ela; eles','sie'),'es':('isso','es'),'wir':('nós','wir'),'ihr':('vocês; dela','ihr'),
 'mich':('me','ich'),'mir':('me; mim','ich'),'dich':('te','du'),'dir':('te; ti','du'),'uns':('nos','wir'),'euch':('vocês; lhes','ihr'),
 'ihn':('o; ele','er'),'ihm':('lhe; nele','er'),'ihnen':('lhes','sie'),'sich':('se','sich'),'einander':('um ao outro','einander'),
 'man':('a gente','man'),'selbst':('mesmo; próprio','selbst'),'jemand':('alguém','jemand'),'niemand':('ninguém','niemand'),
 'mein':('meu','mein'),'meine':('minha','mein'),'dein':('teu','dein'),'deine':('tua','dein'),'sein':('ser; seu','sein'),'seine':('sua','sein'),
 'unser':('nosso','unser'),'unsere':('nossa','unser'),'ihre':('sua; deles','ihr'),'euer':('de vocês','euer'),
 'dieser':('este','dieser'),'diese':('esta; estes','dieser'),'dieses':('este','dieser'),'diesem':('neste','dieser'),'diesen':('este','dieser'),
 'dessen':('cujo','der'),'denen':('aos quais','der'),'welche':('qual; quais','welcher'),
 # --- question words
 'wie':('como','wie'),'wo':('onde','wo'),'was':('o que','was'),'wer':('quem','wer'),'wann':('quando','wann'),'warum':('por que','warum'),
 'wieso':('por que','wieso'),'wohin':('para onde','wohin'),'woher':('de onde','woher'),'wessen':('de quem','wessen'),'welcher':('qual','welcher'),
 # --- conjunctions and particles
 'und':('e','und'),'oder':('ou','oder'),'aber':('mas','aber'),'denn':('pois','denn'),'dass':('que','dass'),'daß':('que','dass'),
 'weil':('porque','weil'),'wenn':('se; quando','wenn'),'als':('quando; do que','als'),'ob':('se','ob'),'obwohl':('embora','obwohl'),
 'damit':('com isso; para que','damit'),'sondern':('mas sim','sondern'),'also':('então','also'),'zwar':('de fato','zwar'),
 'doch':('mas; sim','doch'),'ja':('sim','ja'),'nein':('não','nein'),'nicht':('não','nicht'),'kein':('nenhum','kein'),'keine':('nenhuma','kein'),
 'keinen':('nenhum','kein'),'keiner':('nenhum','kein'),'nichts':('nada','nichts'),'etwas':('algo; um pouco','etwas'),
 # --- adverbs
 'so':('assim; tão','so'),'noch':('ainda','noch'),'schon':('já','schon'),'nur':('só','nur'),'auch':('também','auch'),'immer':('sempre','immer'),
 'wieder':('de novo','wieder'),'jetzt':('agora','jetzt'),'dann':('então','dann'),'da':('lá; pois','da'),
 'hier':('aqui','hier'),'dort':('lá','dort'),'her':('para cá','her'),'hin':('para lá','hin'),'heraus':('para fora','heraus'),'raus':('para fora','heraus'),
 'herein':('para dentro','herein'),'rein':('para dentro','herein'),'hinaus':('para fora','hinaus'),'zurück':('de volta','zurück'),'weg':('embora; fora','weg'),
 'gar':('nem; nada','gar'),'sehr':('muito','sehr'),'ganz':('todo; bem','ganz'),'viel':('muito','viel'),'viele':('muitos','viel'),'mehr':('mais','mehr'),
 'wenig':('pouco','wenig'),'genug':('o bastante','genug'),'fast':('quase','fast'),'kaum':('mal; quase não','kaum'),'etwa':('cerca de','etwa'),
 'eben':('justamente','eben'),'gerade':('agora mesmo','gerade'),'gleich':('já; igual','gleich'),'sofort':('imediatamente','sofort'),
 'endlich':('finalmente','endlich'),'schließlich':('afinal','schließlich'),'plötzlich':('de repente','plötzlich'),'vielleicht':('talvez','vielleicht'),
 'natürlich':('claro','natürlich'),'eigentlich':('na verdade','eigentlich'),'wirklich':('realmente','wirklich'),'wohl':('provavelmente','wohl'),
 'heute':('hoje','heute'),'gestern':('ontem','gestern'),'morgen':('amanhã; manhã','morgen'),'damals':('naquela época','damals'),'bald':('logo','bald'),
 'nie':('nunca','nie'),'oft':('muitas vezes','oft'),'zusammen':('juntos','zusammen'),'allein':('sozinho','allein'),'trotzdem':('mesmo assim','trotzdem'),
 'los':('solto; vamos','los'),'weiter':('adiante; mais','weiter'),'zuerst':('primeiro','zuerst'),'einmal':('uma vez','einmal'),'mal':('vez','mal'),
 # --- da-compounds (Wiktionary glosses these as their bare preposition, which misleads)
 'dafür':('por isso','dafür'),'davon':('disso','davon'),'darauf':('nisso; depois','darauf'),'daran':('nisso','daran'),'dran':('nisso','daran'),
 'darüber':('sobre isso','darüber'),'dabei':('nisso; junto','dabei'),'dazu':('para isso','dazu'),'danach':('depois disso','danach'),
 'deshalb':('por isso','deshalb'),'deswegen':('por isso','deswegen'),'darum':('por isso','darum'),'dadurch':('por meio disso','dadurch'),
 'darin':('dentro disso','darin'),'daraus':('disso','daraus'),'damit':('com isso','damit'),'dagegen':('contra isso','dagegen'),
 # --- prepositions
 'in':('em','in'),'auf':('sobre; em','auf'),'an':('em; a','an'),'zu':('para','zu'),'mit':('com','mit'),'von':('de','von'),'aus':('de; fora de','aus'),
 'bei':('em; perto de','bei'),'nach':('depois; para','nach'),'vor':('antes; diante de','vor'),'über':('sobre','über'),'unter':('sob; entre','unter'),
 'für':('para','für'),'um':('em volta de; às','um'),'durch':('por; através de','durch'),'gegen':('contra','gegen'),'ohne':('sem','ohne'),
 'seit':('desde','seit'),'bis':('até','bis'),'zwischen':('entre','zwischen'),'neben':('ao lado de','neben'),'hinter':('atrás de','hinter'),
 'während':('durante','während'),'wegen':('por causa de','wegen'),'statt':('em vez de','statt'),'außer':('exceto','außer'),'ab':('a partir de','ab'),
 # --- sein / haben / werden
 'ist':('é; está','sein'),'sind':('são; estão','sein'),'bin':('sou; estou','sein'),'bist':('és; está','sein'),'seid':('são; estão','sein'),
 'war':('era; foi','sein'),'waren':('eram; foram','sein'),'warst':('eras; foste','sein'),'wäre':('seria','sein'),'sei':('seja','sein'),'gewesen':('sido','sein'),
 'haben':('ter','haben'),'hat':('tem','haben'),'habe':('tenho','haben'),'hab':('tenho','haben'),'hast':('tens; tem','haben'),'hatte':('tinha','haben'),
 'hatten':('tinham','haben'),'hätte':('teria','haben'),'gehabt':('tido','haben'),
 'werden':('ficar; vir a ser','werden'),'wird':('vai; fica','werden'),'werde':('vou; fico','werden'),'wirst':('vais; ficas','werden'),
 'wurde':('ficou; foi','werden'),'wurden':('ficaram','werden'),'würde':('seria; faria','werden'),'geworden':('tornado','werden'),
 # --- modal verbs
 'können':('poder','können'),'kann':('pode; posso','können'),'kannst':('podes','können'),'könnte':('poderia','können'),'konnte':('podia','können'),
 'müssen':('ter que','müssen'),'muss':('deve; devo','müssen'),'musst':('tens que','müssen'),'musste':('tinha que','müssen'),
 'wollen':('querer','wollen'),'will':('quer; quero','wollen'),'willst':('queres','wollen'),'wollte':('queria','wollen'),
 'sollen':('dever','sollen'),'soll':('deve','sollen'),'sollte':('deveria','sollen'),'solltest':('deverias','sollen'),
 'dürfen':('poder; ter licença','dürfen'),'darf':('pode','dürfen'),'durfte':('podia','dürfen'),
 'mögen':('gostar','mögen'),'mag':('gosta','mögen'),'möchte':('gostaria','mögen'),'möchten':('gostariam','mögen'),
 # --- everyday verbs
 'machen':('fazer','machen'),'macht':('faz','machen'),'mach':('faz','machen'),'gemacht':('feito','machen'),
 'tun':('fazer','tun'),'tut':('faz','tun'),'getan':('feito','tun'),'lassen':('deixar','lassen'),'lass':('deixa','lassen'),'gelassen':('deixado','lassen'),
 'wissen':('saber','wissen'),'weiß':('sei; sabe','wissen'),'weißt':('sabes','wissen'),'wusste':('sabia','wissen'),
 'glauben':('acreditar','glauben'),'glaube':('acho; creio','glauben'),'denken':('pensar','denken'),'bleiben':('ficar','bleiben'),
 'nehmen':('pegar; tomar','nehmen'),'brauchen':('precisar','brauchen'),'halten':('segurar','halten'),'heißen':('chamar-se','heißen'),
 'stehen':('estar de pé','stehen'),'liegen':('estar deitado','liegen'),'sprechen':('falar','sprechen'),'fragen':('perguntar','fragen'),
 'antworten':('responder','antworten'),'bringen':('trazer','bringen'),'fahren':('ir; dirigir','fahren'),'laufen':('correr; andar','laufen'),
 'arbeiten':('trabalhar','arbeiten'),'spielen':('brincar; jogar','spielen'),'essen':('comer','essen'),'trinken':('beber','trinken'),
 'schlafen':('dormir','schlafen'),'sitzen':('estar sentado','sitzen'),'setzen':('sentar; pôr','setzen'),'legen':('pôr; deitar','legen'),
 'ziehen':('puxar','ziehen'),'schauen':('olhar','schauen'),'versuchen':('tentar','versuchen'),'verstehen':('entender','verstehen'),
 'vergessen':('esquecer','vergessen'),'erzählen':('contar','erzählen'),'zeigen':('mostrar','zeigen'),'kennen':('conhecer','kennen'),
 'treffen':('encontrar','treffen'),'warten':('esperar','warten'),'suchen':('procurar','suchen'),'entschuldigen':('desculpar','entschuldigen'),
 'entschuldige':('desculpa','entschuldigen'),'danke':('obrigado','danke'),'bitte':('por favor','bitte'),
 # --- common nouns and adjectives that come out wrong
 'frau':('mulher; senhora','Frau'),'haus':('casa','Haus'),'leute':('gente','Leute'),'mädchen':('menina','Mädchen'),'abend':('noite; tarde','Abend'),
 'paar':('alguns; par','Paar'),'recht':('certo; direito','Recht'),'leid':('pena','Leid'),'alle':('todos','all'),'alles':('tudo','all'),
 'andere':('outro','ander'),'anderen':('outro','ander'),'anders':('diferente','anders'),'besser':('melhor','gut'),'gut':('bom; bem','gut'),
 'schlecht':('ruim','schlecht'),'groß':('grande','groß'),'klein':('pequeno','klein'),'lang':('longo','lang'),'lange':('por muito tempo','lang'),
 'neu':('novo','neu'),'alt':('velho','alt'),'jung':('jovem','jung'),'richtig':('certo','richtig'),'falsch':('errado','falsch'),
 'klar':('claro','klar'),'einfach':('simples; só','einfach'),'schwer':('difícil; pesado','schwer'),'sicher':('certo; seguro','sicher'),
 'genau':('exatamente','genau'),'wahr':('verdadeiro','wahr'),'voll':('cheio','voll'),'leer':('vazio','leer'),
}}

TEXT={
 'en':{
  'open':'Open (O)','play':'Play (space)','mode':'Mode (M)','words_step':'words per step ( [ ] )','speed':'words per minute (↑ ↓ = 5, shift = 25)',
  'chapters':'Chapters (C)','settings':'Settings (S)','support':'Support Speedready','fullscreen':'Fullscreen (F11)','read_along':'Read along: speech sets the pace (A)','speak':'Speak sentence (P)',
  'pacer':'Pacer','rsvp':'RSVP','unknown':'unknown','learned':'learned','web_dictionary':'open in web dictionary','pronounce':'pronounce',
  'translate_selected':'Translate selected text','cancel_selection':'Cancel selection','translate_hint':'Select text, or long-press a word and tap the last word.',
  'welcome_title':'Welcome to Speedready','welcome':'Read in another language without losing the flow.','your_language':'Which language do you speak?','continue':'Continue',
  'reading':'Reading','pauses':'Pauses','look':'Look','dictionary_speech':'Dictionary and speech','beginner_mode':'Beginner mode','language_explanation':'This sets the interface and the language used for translations.',
  'settings_title':'Settings','minutes_left':'{minutes} min left','could_not_open':'Could not open: {error}','no_text':'No text found in that file',
  'no_entry':'No entry. Try the web dictionary button.','not_found':'not found','lookup_failed':'lookup failed','words_learned':'{count} words learned','unknown_words':'{count} unknown words',
  'translation_failed':'Could not open the translation: {error}','select_phrase':'Select a phrase first.','native_language':'native language','interface_language':'interface language','translation_provider':'translation provider',
  'bookmark':'Add/remove bookmark (B)','bookmarks':'Bookmarks (Shift+B)','bookmarks_title':'Bookmarks','add_bookmark':'Bookmark this position','remove_bookmark':'Remove bookmark','bookmark_added':'Bookmark added','bookmark_removed':'Bookmark removed','no_bookmarks':'No bookmarks in this book yet.',
  'beginner':'Show glosses','gloss_ok':'{pair} dictionary ready.','gloss_off':'A gloss in your language above every word you have not learned yet.',
  'gloss_no_book':'Open a book and its dictionary downloads on first use.','gloss_same_lang':'This book is already in {lang}, so there is nothing to gloss.',
  'gloss_loading':'Downloading the {pair} dictionary…{progress}','gloss_unavailable':'No {pair} dictionary: {error}. Beginner mode is on, but the words have no gloss.',
  'open_settings':'Settings','pack_none_published':'none published for this pair yet',
  'library':'Library (L)','library_title':'Library','add_books':'Add books…','remove_from_library':'Remove from library',
  'no_books':'No books yet. Add some, or drag them onto the window.','percent_read':'{percent}% read','not_started':'not started','gone':'file has moved or been deleted',
  'books_added':'{count} books added to the library','not_a_book':'Only .epub and .txt files can be added.',
  'noun_gender':'Color German nouns by gender','masculine':'masculine (der)','feminine':'feminine (die)','neuter':'neuter (das)',
  'privacy':'Privacy','analytics':'Share anonymous usage data',
 },
 'pt':{
  'open':'Abrir (O)','play':'Reproduzir (espaço)','mode':'Modo (M)','words_step':'palavras por passo ( [ ] )','speed':'palavras por minuto (↑ ↓ = 5, shift = 25)',
  'chapters':'Capítulos (C)','settings':'Configurações (S)','support':'Apoiar o Speedready','fullscreen':'Tela cheia (F11)','read_along':'Leitura em voz alta acompanhando o texto (A)','speak':'Ouvir frase (P)',
  'pacer':'Leitura','rsvp':'RSVP','unknown':'desconhecida','learned':'aprendida','web_dictionary':'abrir no dicionário web','pronounce':'ouvir pronúncia',
  'translate_selected':'Traduzir trecho selecionado','cancel_selection':'Cancelar seleção','translate_hint':'Selecione um trecho ou segure uma palavra e toque na última.',
  'welcome_title':'Bem-vinda ao Speedready','welcome':'Leia em outro idioma sem perder o ritmo.','your_language':'Qual idioma você fala?','continue':'Continuar',
  'reading':'Leitura','pauses':'Pausas','look':'Aparência','dictionary_speech':'Dicionário e voz','beginner_mode':'Modo iniciante','language_explanation':'Isso define a interface e o idioma das traduções.',
  'settings_title':'Configurações','minutes_left':'faltam {minutes} min','could_not_open':'Não foi possível abrir: {error}','no_text':'Nenhum texto foi encontrado no arquivo',
  'no_entry':'Nenhuma definição. Tente o dicionário web.','not_found':'não encontrada','lookup_failed':'falha na consulta','words_learned':'{count} palavras aprendidas','unknown_words':'{count} palavras desconhecidas',
  'translation_failed':'Não foi possível abrir a tradução: {error}','select_phrase':'Selecione um trecho primeiro.','native_language':'idioma nativo','interface_language':'idioma da interface','translation_provider':'serviço de tradução',
  'bookmark':'Adicionar/remover favorito (B)','bookmarks':'Favoritos (Shift+B)','bookmarks_title':'Favoritos','add_bookmark':'Salvar esta posição','remove_bookmark':'Remover favorito','bookmark_added':'Posição salva','bookmark_removed':'Favorito removido','no_bookmarks':'Este livro ainda não tem favoritos.',
  'beginner':'Mostrar traduções','gloss_ok':'Dicionário {pair} pronto.','gloss_off':'Uma tradução no seu idioma acima de cada palavra que você ainda não aprendeu.',
  'gloss_no_book':'Abra um livro e o dicionário é baixado no primeiro uso.','gloss_same_lang':'Este livro já está em {lang}, então não há o que traduzir.',
  'gloss_loading':'Baixando o dicionário {pair}…{progress}','gloss_unavailable':'Sem dicionário {pair}: {error}. O modo iniciante está ligado, mas as palavras ficam sem tradução.',
  'open_settings':'Configurações','pack_none_published':'ainda não publicado para este par',
  'library':'Biblioteca (L)','library_title':'Biblioteca','add_books':'Adicionar livros…','remove_from_library':'Remover da biblioteca',
  'no_books':'Nenhum livro ainda. Adicione alguns ou arraste-os para a janela.','percent_read':'{percent}% lido','not_started':'não iniciado','gone':'o arquivo foi movido ou excluído',
  'books_added':'{count} livros adicionados à biblioteca','not_a_book':'Só é possível adicionar arquivos .epub e .txt.',
  'noun_gender':'Cores de gênero nos substantivos (alemão)','masculine':'masculino (der)','feminine':'feminino (die)','neuter':'neutro (das)',
  'privacy':'Privacidade','analytics':'Compartilhar dados de uso anônimos',
 }
}
POS='Noun|Proper noun|Verb|Adjective|Adverb|Pronoun|Preposition|Conjunction|Interjection|Numeral|Article|Particle|Determiner|Contraction|Phrase'
BLOCK={'p','div','br','h1','h2','h3','h4','h5','h6','li','blockquote','tr','section','article','dd','dt','pre','hr'}
END_RE=re.compile(r'[.!?…。！？؟]["\'”’“‘)»«]*$');COMMA_RE=re.compile(r'[,;:]["\'”’“‘)»«]*$')  # German closes quotes with « and “
UA={'User-Agent':'Speedready/1.0 (https://github.com/cYoren/speedready) python-urllib'}
strip=lambda w:re.sub(r'^\W+|\W+$','',w)
CLEAN=1   # positions saved without this flag index the raw word list (what add() sees) and are remapped once through Book.old2new
DROP='\x00'  # the parser prefixes words it knows are not text (page <title>s, footnote markers); clean() drops them, raw word counts stay put
FRONT=re.compile(r'(cover|titel(seite)?|title( page)?|inhalt(sverzeichnis)?|(table of )?contents|impressum|copyright|widmung|dedication|(das |zum )?buch|(der |über den )?autor(in)?|about the author|introduction|how to read.*)',re.I)
PAGE_NUM=re.compile(r'(?:[-–—|\[(]\s*)?(?:(?:seite|page|s\.|p\.)\s*)?\d{1,4}(?:\s*[-–—|\])])?',re.I)  # '– 7 –', '[7]', 'Seite 7', '7'

TEXT['en'].update(discover='Download free books',catalog_query='Title or author',all_languages='All languages',catalog_loading='Loading catalog…',more_books='More books',book_url='Direct EPUB or text link',download_read='Download and read',catalog_rights='Books stay in your library for offline reading. From other libraries, download an EPUB or text file and use Add books.',downloading='Downloading book…',download='Download',catalog_count='{count} books found',catalog_error='Catalog unavailable.',download_error='Could not download. Check your connection or use Add books.',language_code='Language code, e.g. ar, ja, zh. Press Enter to save.',book_language='Book language')
TEXT['pt'].update(discover='Baixar livros gratuitos',catalog_query='Título ou autor',all_languages='Todos os idiomas',catalog_loading='Carregando catálogo…',more_books='Mais livros',book_url='Link direto para EPUB ou texto',download_read='Baixar e ler',catalog_rights='Os livros ficam na biblioteca para leitura offline. Em outras bibliotecas, baixe EPUB ou texto e use Adicionar livros.',downloading='Baixando livro…',download='Baixar',catalog_count='{count} livros encontrados',catalog_error='Catálogo indisponível.',download_error='Não foi possível baixar. Verifique a conexão ou use Adicionar livros.',language_code='Código do idioma, como ar, ja, zh. Pressione Enter para salvar.',book_language='Idioma do livro')

def system_lang():
    code=(locale.getlocale()[0] or os.environ.get('LANG','en')).split('_')[0].split('.')[0].lower()
    return code if code in dict(LANGUAGES) else 'en'
def tr(lang,key,/,**values):   # positional-only: a message may legitimately have a {lang} or {key} placeholder
    text=TEXT.get(lang,TEXT['en']).get(key,TEXT['en'].get(key,key.replace('_',' ')))
    return text.format(**values) if values else text
def atomic_text(path,text):
    tmp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        with tmp.open('wb' if isinstance(text,(bytes,bytearray)) else 'w') as f:f.write(text);f.flush();os.fsync(f.fileno())
        tmp.replace(path)
        fd=None
        try:fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY);os.fsync(fd)
        except OSError:pass
        finally:
            if fd is not None:os.close(fd)
    except Exception:
        try:tmp.unlink(missing_ok=True)
        except OSError:pass
        raise
def read_config(path=None):
    """Load config.json. A missing file or missing analytics choice is never chosen (on by default).
    An unreadable file, or an analytics choice that is not a boolean, counts as off until it can be
    read, and the unreadable text is backed up before defaults are used."""
    path=path or CFG_FILE;cfg=dict(DEFAULTS);raw=None
    if path.exists():
        try:
            raw=path.read_bytes();data=json.loads(raw.decode('utf-8'))
            if not isinstance(data,dict):raise ValueError('not an object')
            cfg.update(data)
            if 'analytics' in data and not isinstance(data['analytics'],bool):
                cfg['analytics']=False
                try:
                    bak=path.with_name(path.name+'.bak')
                    if not bak.exists():atomic_text(bak,raw)
                except Exception:pass
        except Exception:
            try:
                if raw is not None:
                    bak=path.with_name(path.name+'.bak')
                    if not bak.exists():atomic_text(bak,raw)
            except Exception:pass
            cfg=dict(DEFAULTS);cfg['analytics']=False
    return cfg
PACK_TABLES={'meta','forms','gloss','freq'}
HTTP_UA={'User-Agent':'Speedready/1.0 (https://github.com/cYoren/speedready)'}
def unique_part(path):
    return path.with_name(f'.{path.name}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex}.part')
def stream_download(url,dest,progress=None,limit=None,timeout=30):
    """Download to a file, checking Content-Length when the server sends one. Returns (bytes, sha256 hex)."""
    req=urllib.request.Request(url,headers=HTTP_UA)
    got=0;expected=None;h=hashlib.sha256()
    with urllib.request.urlopen(req,timeout=timeout) as r, open(dest,'wb') as f:
        cl=r.headers.get('Content-Length')
        expected=int(cl) if cl and cl.isdigit() else None
        while True:
            chunk=r.read(1<<16)
            if not chunk:break
            got+=len(chunk)
            if limit and got>limit:raise ValueError('file exceeds size limit')
            f.write(chunk);h.update(chunk)
            if progress:progress(got,expected)
        f.flush();os.fsync(f.fileno())
    if expected is not None and got!=expected:raise OSError('incomplete download')
    if got==0:raise OSError('empty download')
    return got,h.hexdigest()
def fetch_published_sha256(url):
    """The .sha256 sidecar when the release publishes one; None for older releases without it."""
    req=urllib.request.Request(url+'.sha256',headers=HTTP_UA)
    try:
        with urllib.request.urlopen(req,timeout=15) as r:text=r.read(256).decode('ascii','replace').strip()
    except urllib.error.HTTPError as e:
        if e.code in(403,404,410):return None
        raise
    token=(text.split() or [''])[0].lower()
    if not re.fullmatch(r'[0-9a-f]{64}',token):raise ValueError('published checksum is malformed')
    return token
def validate_pack(path,src=None,tgt=None):
    """A complete, readable gloss pack: SQLite header, required tables, integrity check and meta built marker."""
    p=Path(path)
    try:
        if not p.is_file() or p.stat().st_size<100:return False
        with p.open('rb') as f:
            if f.read(16)!=b'SQLite format 3\x00':return False
        db=sqlite3.connect(p.resolve().as_uri()+'?mode=ro',uri=True)
        try:
            tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not PACK_TABLES<=tables:return False
            if db.execute('PRAGMA integrity_check').fetchone()[0]!='ok':return False
            meta=dict(db.execute('SELECT key,value FROM meta'))
            if not meta.get('built'):return False
            if src and meta.get('src') and meta['src']!=src:return False
            if tgt and meta.get('tgt') and meta['tgt']!=tgt:return False
            return True
        finally:db.close()
    except Exception:return False
def validate_voice_file(path,ext):
    p=Path(path)
    try:
        size=p.stat().st_size
        if size<16:return False
        if ext.endswith('.json'):
            data=json.loads(p.read_text(encoding='utf-8'))
            return isinstance(data,dict) and bool(data)
        with p.open('rb') as f:head=f.read(64)
        if head.lstrip().startswith(b'<'):return False   # an HTML error page, not a model
        return size>1024
    except Exception:return False
def normalize_book_state(raw):return {'position':raw} if isinstance(raw,int) else dict(raw or {})
def library_entries(pos):
    """Every book ever opened, newest first. positions.json is already the library; '_last' is a
    pointer, not a book, and very old entries were keyed by bare filename before paths were used."""
    out=[(k,normalize_book_state(v)) for k,v in pos.items() if k!='_last' and k.startswith('/')]
    return sorted(out,key=lambda kv:kv[1].get('read_at',0),reverse=True)
def make_translation_url(provider,text,src,tgt):
    if provider=='google':return 'https://translate.google.com/?'+urllib.parse.urlencode({'sl':src,'tl':tgt,'text':text,'op':'translate'})
    return f'https://www.deepl.com/translator#{src}/{tgt}/{urllib.parse.quote(text,safe="")}'
def lemma_of(w,lang):
    w=strip(w)
    if not w:return ''
    try:return simplemma.lemmatize(w,lang=lang).lower() if simplemma else w.lower()
    except Exception:return w.lower()
CONNECTORS=set('a an the of and or in on at to for by with from der die das des dem den und oder von zu im am an auf mit für le la les de du des et à au aux en el los las del y il lo gli di e o os as do da dos das em no na het een van op och i av på ett w z na do и в на с к о'.split())   # the only lowercase words a heading may have ('The End of the Road', 'Die Mühle im Koselbruch')
def table(spec):return dict(x.strip().split('=',1) for x in spec.split(',') if '=' in x)
_genders=None
def gender_data():
    """{noun form: readings}, loaded once; {} when the data file is missing (then nothing is colored)."""
    global _genders
    if _genders is None:
        here=Path(__file__).parent;f=next((x for x in(here/'web'/'genders-de.json.gz',here/'genders-de.json.gz') if x.exists()),here)   # repo, or next to the script (flatpak)
        _genders=gender.load(f) if gender and f.is_file() else {}
    return _genders
def merged(cfg,key):
    """A 'k=v, k=v' setting layered over its default, so a user who customized one language in an
    older version still picks up the languages added since. Their entries always win."""
    return {**table(DEFAULTS[key]),**table(cfg[key])}

# ---------------------------------------------------------------- book
class Html(HTMLParser):
    """Body text with newlines at block boundaries; records the word count at wanted anchors (for the chapter list)."""
    def __init__(s,anchors=(),lang=''):super().__init__();s.lang=lang;s.out=[];s.skip=0;s.head=0;s.sup=0;s.want=set(anchors);s.found={}
    def handle_starttag(s,t,a):
        s.skip+=t in('style','script');s.head+=t=='head';s.sup+=t=='sup';t in BLOCK and s.out.append('\n')
        i=dict(a).get('id')
        if i in s.want:s.found[i]=len(tokenize(''.join(s.out),s.lang))
    def handle_endtag(s,t):s.skip-=t in('style','script');s.head-=t=='head';s.sup=max(0,s.sup-(t=='sup'));t in BLOCK and s.out.append('\n')
    def handle_data(s,d):
        if s.skip:return
        d=re.sub(r'[\r\n]+',' ',d)
        if s.head or s.sup and re.fullmatch(r'\s*[\[(]?[\d*†‡]{1,3}[\])]?\s*',d):d=re.sub(r'(\S+)',DROP+r'\1',d)   # 'fool¹' -> 'fool'
        s.out.append(d)

class NavHtml(HTMLParser):
    """Prefer the EPUB navigation marked as toc over landmarks or page lists."""
    def __init__(s):super().__init__();s.groups=[];s.nav=0;s.current=None;s.href=None;s.text=[]
    @property
    def links(s):
        if not s.groups:return []
        return next((links for toc,links in s.groups if toc),s.groups[0][1])
    def handle_starttag(s,t,a):
        attrs=dict(a)
        if t=='nav':
            if not s.nav:
                s.current=[];s.groups.append(('toc' in attrs.get('epub:type','').split(),s.current))
            s.nav+=1
        if t=='a' and s.nav:s.href=attrs.get('href');s.text=[]
    def handle_endtag(s,t):
        if t=='a' and s.href:
            s.current.append((' '.join(''.join(s.text).split()),s.href));s.href=None
        if t=='nav':s.nav=max(0,s.nav-1)
    def handle_data(s,d):
        if s.href:s.text.append(d)

def book_title(path):
    """The name a reader would recognise, for the library list. Reads only container.xml and the OPF,
    never the book's text. Falls back to the filename, which is all a .txt or a broken epub can offer."""
    try:
        if path.lower().endswith('.epub'):
            z=zipfile.ZipFile(path)
            opf_path=ET.fromstring(z.read('META-INF/container.xml')).find('.//{*}rootfile').get('full-path')
            t=' '.join((ET.fromstring(z.read(opf_path)).findtext('.//{*}title') or '').split())
            if t:return t[:120]
    except Exception:pass
    return Path(path).stem.replace('_',' ')[:120]

def read_epub(path):
    """-> [(text, [(title, word_offset_in_text)])] per spine file, lang"""
    z=zipfile.ZipFile(path);names=set(z.namelist());inflated=0
    def read(name):
        nonlocal inflated
        info=z.getinfo(name);inflated+=info.file_size
        if info.file_size>40*1024*1024 or inflated>120*1024*1024:raise ValueError('EPUB text is too large')
        return z.read(name)
    opf_path=ET.fromstring(read('META-INF/container.xml')).find('.//{*}rootfile').get('full-path')
    opf=ET.fromstring(read(opf_path));d=posixpath.dirname(opf_path);d=d+'/' if d else ''
    lang=lang_code(opf.findtext('.//{*}language') or '');authors=' '.join(x.text or '' for x in opf.iterfind('.//{*}creator'));items={i.get('id'):i for i in opf.iterfind('.//{*}item')}
    def resolve(base,href):
        f,_,anchor=urllib.parse.unquote(href).partition('#');return posixpath.normpath(posixpath.join(posixpath.dirname(base),f)) if f else base,anchor
    toc=[]  # (title, file, anchor)
    nav=next((i for i in items.values() if 'nav' in (i.get('properties') or '').split()),None)
    if nav is not None:
        np=posixpath.normpath(d+urllib.parse.unquote(nav.get('href')));p=NavHtml();p.feed(read(np).decode('utf-8','replace'))
        toc=[(t,*resolve(np,h)) for t,h in p.links]
    elif (ncx:=items.get(opf.find('.//{*}spine').get('toc') or '')) is not None:
        np=posixpath.normpath(d+urllib.parse.unquote(ncx.get('href')));x=ET.fromstring(read(np))
        toc=[(' '.join((n.findtext('.//{*}text') or '').split()),*resolve(np,n.find('.//{*}content').get('src'))) for n in x.iterfind('.//{*}navPoint')]
    out=[]
    for r in opf.iterfind('.//{*}itemref'):  # spine order
        item=items.get(r.get('idref'))
        if item is None:continue
        name=posixpath.normpath(d+urllib.parse.unquote(item.get('href')))
        if name not in names:continue
        mine=[(t,a) for t,f,a in toc if f==name];p=Html((a for t,a in mine if a),lang);p.feed(read(name).decode('utf-8','replace'))
        out.append((''.join(p.out),[(t,p.found.get(a) if a else 0) for t,a in mine]))  # None = anchor missing (broken epub), Book searches the title text
    return out,lang,authors

class Book:
    def __init__(s,path,txt_lang):
        s.path=path;s.name=Path(path).name;s.title=book_title(path);s.words=[];s.para_start=[];s.chapters=[];s.old2new=[]
        if path.lower().endswith('.epub'):
            parts,s.lang,authors=read_epub(path)
            for text,toc in parts:
                base=len(s.words);s.add(text);s.chapters+=[(t,base+off if off is not None else None) for t,off in toc]
            s.clean(s.title+' '+authors);s.resolve_missing()
        else:  # hard-wrapped txt (Gutenberg): blank lines separate paragraphs, single newlines are just wrapping
            s.lang=txt_lang;text=decode_text(Path(path).read_bytes())
            if re.search(r'\n[ \t]*\n',text):text=re.sub(r'(?<!\n)\n(?![ \t]*\n)',' ',text)
            s.add(text);s.clean(s.title)
        s.n=len(s.words);s.chapters=[(t,i) for t,i in s.chapters if t and i<s.n];s.chapter_idx=[i for t,i in s.chapters]
        s.lemmas=[lemma_of(w,s.lang) for w in s.words]
        s.genders=gender.genders(s.words,gender_data(),s.para_start) if s.lang=='de' and gender_data() else None
    def clean(s,names):
        """Drop what the printed page left behind: page numbers, running headers (the title or author, repeated),
        and rejoin the sentences they cut in two. s.old2new maps word indices from before cleaning, for saved positions."""
        P=s.para_start+[len(s.words)];pre=[];paras=[]
        for k in range(len(s.para_start)):   # words the parser marked as not text go first
            p=[]
            for w in s.words[P[k]:P[k+1]]:
                pre.append((len(paras),len(p)));w=w.split(DROP)[0];w and p.append(w)
            paras.append(p)
        texts=[' '.join(p) for p in paras]
        meta={x for x in(strip(w).lower() for w in names.split()) if x};count={}
        for t,p in zip(texts,paras):
            if len(p)<=8:count[t]=count.get(t,0)+1
        def header(t,p):
            ws={x for x in(strip(w).lower() for w in p) if x}
            return len(p)<=8 and count[t]>=5 and ws and ws<=meta
        big=[p for p in paras if len(p)>=4]   # a book whose 'paragraphs' mostly stop mid-sentence is one line per paragraph (converted from PDF)
        lines=bool(big) and sum(not END_RE.search(p[-1]) for p in big)>len(big)/2
        words=[];starts=[];first=[];cut=False
        for k,(p,t) in enumerate(zip(paras,texts)):
            first.append(len(words))
            if not p:continue
            open_=bool(words) and not END_RE.search(words[-1]) and any(c.isalpha() for c in words[-1])   # last kept paragraph stops mid-sentence
            if header(t,p) or PAGE_NUM.fullmatch(t) and (not t.isdigit() or open_):   # a bare number is a chapter heading unless it splits a sentence
                first[-1]=None;cut=True;continue
            lower=re.fullmatch(r'[^\W\d_A-ZÄÖÜ]+[,.;:!?]?',p[0]);run=len(words)-starts[-1] if starts else 0
            hw=[w for w in words[starts[-1]:] if any(c.isalnum() for c in w)] if starts else []   # 'Chapter One', 'The End of the Road': capitals, short connectors
            head=bool(hw) and run<=8 and(hw[0][:1].isupper() or hw[0][:1].isdigit()) and all(w[:1].isupper() or w[:1].isdigit() or w.lower() in CONNECTORS for w in hw)
            if open_ and (lines and run>=4 and not head or lower and (cut or run>=12)):   # continuation: a cut page, a long paragraph, or a wrapped line
                if lower and (cut or lines) and re.search(r'[^\W\d_]-$',words[-1]) and p[0] not in('und','oder','bis','sowie','als','and','or'):
                    words[-1]=words[-1][:-1]+p[0];p=p[1:];first[-1]-=1   # 'Mühlen-' | page break | 'knappe'
            else:starts.append(len(words))
            words+=p;cut=False
        nxt=len(words);start=[]
        for f in reversed(first):nxt=f if f is not None else nxt;start.append(nxt)   # a dropped paragraph maps to the next kept word
        start.reverse();at=lambda k,j:min(start[k]+j if first[k] is not None else start[k],len(words))
        old2new=[at(k,j) for k,j in pre]+[len(words)]   # the extra slot: an anchor right at the end of the text
        # a word merged into its predecessor, or a dropped marker word, maps onto a neighbour: close enough for a reading position
        s.chapters=[(t,old2new[min(i,len(pre))] if i is not None else None) for t,i in s.chapters];s.words,s.para_start,s.old2new=words,starts,old2new[:-1]
    def remap(s,i):return min(s.old2new[i] if 0<=i<len(s.old2new) else i,max(0,len(s.words)-1)) if s.old2new else i
    def start(s):
        """Where a new book should open: the first chapter that is not cover, title page, contents or imprint."""
        return next((i for t,i in s.chapters if not FRONT.fullmatch(t.strip(' .:')) and i<s.n*0.2),0) if s.chapters else 0
    def resolve_missing(s):
        """Broken epubs point at anchors that don't exist: find each title as a short heading paragraph instead, skipping the book's own table of contents."""
        if all(i is not None for t,i in s.chapters):return
        norm=lambda ws:' '.join(strip(x).lower() for x in ws)
        heads={}
        for k,p in enumerate(s.para_start):
            q=s.para_start[k+1] if k+1<len(s.para_start) else len(s.words)
            if q-p<=12:heads.setdefault(norm(s.words[p:q]),[]).append((p,q))
        titles=[norm(t.split()) for t,_ in s.chapters];res=[]
        for k,(t,i) in enumerate(s.chapters):
            if i is None:
                nxt=titles[k+1] if k+1<len(titles) else None
                i=next((p for p,q in heads.get(titles[k],[]) if not(nxt and nxt in norm(s.words[q:q+len(nxt.split())+12]))),None)  # a heading with the next title right behind it is the TOC page
            res.append((t,i))
        res=[(t,i) for t,i in res if i is not None];out=[]
        for k,(t,i) in enumerate(res):  # keep the in-order ones, drop outliers (e.g. a title only found in a back-of-book index)
            if (not out or i>out[-1][1]) and (k+1==len(res) or i<res[k+1][1]):out.append((t,i))
        s.chapters=out
    def add(s,text):
        for para in text.split('\n'):
            ws=tokenize(para,getattr(s,'lang',''))
            if ws:s.para_start.append(len(s.words));s.words.extend(ws)
    def is_para_start(s,i):k=bisect.bisect_left(s.para_start,i);return k<len(s.para_start) and s.para_start[k]==i
    def para_of(s,i):return s.para_start[bisect.bisect_right(s.para_start,i)-1]
    def sent_start(s,i):
        while i>0 and not s.is_para_start(i) and not END_RE.search(s.words[i-1]):i-=1
        return i
    def sent_end(s,i):
        while i<s.n-1 and not END_RE.search(s.words[i]) and not s.is_para_start(i+1):i+=1
        return i+1
    def sentence(s,i):return ' '.join(s.words[s.sent_start(i):s.sent_end(i)])
    def chapter(s,i):k=bisect.bisect_right(s.chapter_idx,i)-1;return s.chapters[k][0] if k>=0 else ''

# ---------------------------------------------------------------- dictionary + speech
class Dict:
    """Wiktionary lookups, one request per wiktionary, cached on disk."""
    def __init__(s):s.cache=json.loads(CACHE.read_text()) if CACHE.exists() else {};s.last={};s.lock=threading.Lock()
    def get(s,url,retry=True,raw=False):
        if url in s.cache:return s.cache[url]
        host=urllib.parse.urlsplit(url).netloc
        time.sleep(max(0,s.last.get(host,0)+0.6-time.time()));s.last[host]=time.time()  # ponytail: crude per-host throttle, Wikimedia 429s on bursts
        try:r=urllib.request.urlopen(urllib.request.Request(url,headers=UA),timeout=8);s.cache[url]=r.read().decode('utf-8','replace') if raw else json.load(r)
        except urllib.error.HTTPError as e:
            if e.code==404:s.cache[url]=None
            elif e.code==429 and retry:time.sleep(float(e.headers.get('Retry-After') or 5));return s.get(url,retry=False)
            elif e.code==429:raise RuntimeError('Wiktionary rate limit hit, wait a minute')
            else:raise
        with s.lock:atomic_text(CACHE,json.dumps(s.cache))   # two lookups in flight must not interleave the file
        return s.cache[url]
    def en(s,word,lang):  # en.wiktionary definition API: only the book-language section
        d=s.get(f'https://en.wiktionary.org/api/rest_v1/page/definition/{urllib.parse.quote(word)}');out=[]
        for e in (d or {}).get(lang,[]):
            defs=[x for x in (html.unescape(re.sub(r'<[^>]+>','',x['definition'])).strip() for x in e['definitions']) if x][:6]
            defs and out.append(e['partOfSpeech']+'\n'+'\n'.join(f'  {k}. {x}' for k,x in enumerate(defs,1)))
        return '\n'.join(out)
    def extract(s,wl,word,lang):  # any other wiktionary: plain-text page extract
        q=urllib.parse.urlencode({'action':'query','prop':'extracts','explaintext':1,'redirects':1,'format':'json','titles':word})
        d=s.get(f'https://{wl}.wiktionary.org/w/api.php?{q}');t=next(iter(d['query']['pages'].values())).get('extract','') if d else ''
        if t and wl!=lang and lang in SECTION:m=re.search(rf'^== {SECTION[lang]} ==\n(.*?)(?=^== |\Z)',t,re.S|re.M);t=m.group(1) if m else ''
        return re.sub(r'\n{3,}','\n\n',t.strip())[:2500]
    def duden(s,word):
        w=word.translate(str.maketrans({'ä':'ae','ö':'oe','ü':'ue','Ä':'Ae','Ö':'Oe','Ü':'Ue','ß':'sz'}))
        h=s.get(f'https://www.duden.de/rechtschreibung/{urllib.parse.quote(w)}',raw=True) or ''
        txt=lambda x:html.unescape(re.sub(r'\s+',' ',re.sub(r'<[^>]+>',' ',x))).strip()
        kind=re.search(r'Wortart:.*?<dd[^>]*>(.*?)</dd>',h,re.S);means=[txt(m) for m in re.findall(r'<div class="enumeration__text">(.*?)</div>',h,re.S)]
        if not means:m=re.search(r'<div[^>]*id="bedeutung".*?<p>(.*?)</p>',h,re.S);means=[txt(m.group(1))] if m else []
        return (txt(kind.group(1))+'\n' if kind else '')+'\n'.join(f'  {k}. {x}' for k,x in enumerate(means[:8],1)) if means else ''
    def lookup(s,word,lemma,lang,langs,emit=lambda out:None):
        """-> [(source, text)], gloss for Anki. Lemma first, the inflected form only if the lemma has no entry.
        emit(out so far) after each source, so the first answer shows without waiting for the slowest."""
        out=[];gloss=''
        for wl in langs:
            if wl=='duden' and lang!='de':continue
            for cand in dict.fromkeys([lemma,word]):
                t=s.duden(cand) if wl=='duden' else s.en(cand,lang) if wl=='en' else s.extract(wl,cand,lang)
                if t:out.append((f'{cand}  ·  {"Duden" if wl=="duden" else wl+".wiktionary"}',t));gloss=gloss or (s.gloss(t,cand) if wl not in('en','duden') else re.sub(r'\s+',' ',t)[:300]);emit(list(out));break
        return out,gloss
    @staticmethod
    def gloss(t,cand):
        m=re.search(rf'^===+ (?:{POS}) ===+\n(.*?)(?=^==|\Z)',t,re.S|re.M)
        return ' / '.join(l for l in (m.group(1) if m else t).splitlines() if l.strip() and not l.startswith(('=',cand)))[:300]

class TTS:
    """Piper text to speech; voices are fetched from HuggingFace on first use."""
    def __init__(s):
        s.voices={};s.rate={};s.proc=None;s.lock=threading.Lock();VOICES.mkdir(parents=True,exist_ok=True)
        for f in VOICES.glob('ra-*.wav'):f.unlink()
        s.player=next((p for p in(['pw-play'],['paplay'],['aplay','-q'],['ffplay','-nodisp','-autoexit','-loglevel','quiet']) if shutil.which(p[0])),None)
    def _download_voice(s,name,ext,sub):
        dest=VOICES/(name+ext);tmp=unique_part(dest)
        try:
            stream_download(f'https://huggingface.co/rhasspy/piper-voices/resolve/main/{sub}/{name}{ext}',tmp)
            if not validate_voice_file(tmp,ext):raise OSError('downloaded voice is damaged')
            os.replace(tmp,dest)
        finally:
            try:tmp.unlink(missing_ok=True)
            except OSError:pass
    def voice(s,name,status):
        if name in s.voices:return s.voices[name]
        from piper import PiperVoice
        loc,who,q=name.split('-',2);sub=f'{loc.split("_")[0]}/{loc}/{who}/{q}'
        for ext in('.onnx','.onnx.json'):
            f=VOICES/(name+ext)
            if f.exists() and not validate_voice_file(f,ext):
                try:f.unlink()
                except OSError:pass
            if not f.exists():status(f'downloading voice {name}…');s._download_voice(name,ext,sub)
        try:s.voices[name]=PiperVoice.load(str(VOICES/(name+'.onnx')))
        except Exception:
            # the model failed to load although the quick checks passed: treat it as damaged and fetch once more
            for ext in('.onnx','.onnx.json'):
                try:(VOICES/(name+ext)).unlink()
                except OSError:pass
                status(f'downloading voice {name}…');s._download_voice(name,ext,sub)
            s.voices[name]=PiperVoice.load(str(VOICES/(name+'.onnx')))
        return s.voices[name]
    def synth(s,text,name,status,scale=1.0):
        """-> (wav path, seconds). Cached per text+speed."""
        from piper import SynthesisConfig
        with s.lock:
            v=s.voice(name,status);wav=VOICES/f'ra-{abs(hash((text,name,round(scale,2)))):x}.wav'
            if not wav.exists():
                with wave.open(str(wav),'wb') as f:v.synthesize_wav(text,f,SynthesisConfig(length_scale=scale))
        with wave.open(str(wav)) as f:return wav,f.getnframes()/f.getframerate()
    def natural_rate(s,name,status):  # words per second of this voice at speed 1
        if name not in s.rate:
            txt='Die Mühle im Koselbruch mahlte Tag für Tag, werktags und sonntags, vom frühen Morgen an bis zum Einbruch der Dunkelheit.' if name.startswith('de') else 'The quick brown fox jumps over the lazy dog while the sun sets slowly behind the distant hills.'
            s.rate[name]=len(txt.split())/s.synth(txt,name,status)[1]
        return s.rate[name]
    def play(s,wav):
        s.stop_audio()
        if not s.player:raise RuntimeError('no audio player found (pw-play/paplay/aplay/ffplay)')
        s.proc=subprocess.Popen(s.player+[str(wav)])
    def stop_audio(s):s.proc and s.proc.poll() is None and s.proc.kill()
    def say(s,text,name,status):
        def go():
            try:wav,_=s.synth(text,name,status);s.play(wav);status('')
            except Exception as e:status(f'speech failed: {e}')
        threading.Thread(target=go,daemon=True).start()

CLOSED_POS={'article','det','conj','prep','preposition','particle'}   # a common word's gloss should be its grammatical sense, not a homograph
COMMON_RANK=250        # the words frequent enough to need the stricter scoring above

def pick_gloss(rows,surface,rank):
    """The one row to gloss a surface word with. rows are (word,pos,tgt,prio) in pack order, rank is the
    word's frequency rank (None when unranked). tools/export_web.py calls this too, so the web and desktop
    readers cannot drift apart again on which sense they show."""
    common=bool(rank and rank<=COMMON_RANK)
    def score(r):
        word,pos,tgt,prio=r
        exact=0 if word==surface else 1 if word.lower()==surface.lower() else 2
        return (exact if common else 0,0 if common and pos in CLOSED_POS else 1,prio,exact,len(tgt))
    return min(rows,key=score) if rows else None

class Gloss:
    """Offline gloss pack (tools/build_pack.py) + the learner's 'learned' list. db stays None until the pack is on disk;
    error says why it never will be, so beginner mode can say so instead of rendering a page of blank glosses."""
    def __init__(s,src,tgt,status,on_change,path=None):
        s.src,s.tgt=src,tgt;s.path=Path(path) if path else PACKS/f'gloss-{src}-{tgt}.sqlite';s.learned_file=DIR/f'learned-{src}-{tgt}.txt'
        s.learned=set(s.learned_file.read_text().split()) if s.learned_file.exists() else set();s.cache={};s.db=None
        s.error=None;s.progress=''
        if s.path.exists():
            if validate_pack(s.path,src,tgt):s.db=sqlite3.connect(s.path,check_same_thread=False)
            else:
                # damaged file already on disk: keep it aside and load the pack again
                try:
                    bad=s.path.with_name(s.path.name+'.damaged');os.replace(s.path,bad)
                except OSError:
                    try:s.path.unlink()
                    except OSError:pass
        if not s.db:
            if src not in dict(LANGUAGES) or tgt not in dict(LANGUAGES):s.error='pack_none_published'
            else:threading.Thread(target=s.fetch,args=(status,on_change),daemon=True).start()
    @property
    def pair(s):return f'{s.src.upper()}→{s.tgt.upper()}'
    def fetch(s,status,on_change):
        PACKS.mkdir(parents=True,exist_ok=True);tmp=unique_part(s.path)
        def note(pct=''):s.progress=pct;status(f'downloading {s.pair} dictionary…{pct}');GLib.idle_add(on_change)
        try:
            note()  # report progress every few percent, not on every network block
            url=PACK_URL.format(src=s.src,tgt=s.tgt)
            expected_hash=fetch_published_sha256(url)
            last=[-1]
            def progress(got,total):
                if not total:return
                pct=got*100//total
                if pct//5!=last[0]//5 or got==total:last[0]=pct;note(f' {pct}%')
            got,digest=stream_download(url,tmp,progress=progress)
            if expected_hash and digest!=expected_hash:raise OSError('download checksum mismatch')
            if not validate_pack(tmp,s.src,s.tgt):raise OSError('downloaded dictionary is damaged or incomplete')
            os.replace(tmp,s.path)
            s.db=sqlite3.connect(s.path,check_same_thread=False);s.progress='';status('')
            posthog and posthog.track('pack_downloaded',pack=f'{s.src}-{s.tgt}')   # the language pair, never what is in it
        except Exception as e:
            s.error=pack_error(e);s.progress=''
            try:tmp.unlink(missing_ok=True)
            except OSError:pass
            status(f'no {s.pair} dictionary: {s.error}')
        GLib.idle_add(on_change)              # success or failure, the banner needs to hear about it
    def lemma(s,w):
        if not s.db:return w
        for c in dict.fromkeys((w,w.lower(),w.capitalize())):
            r=s.db.execute('SELECT lemma FROM forms WHERE form=?',(c,)).fetchone()
            if r:return r[0]
            if s.db.execute('SELECT 1 FROM gloss WHERE word=? LIMIT 1',(c,)).fetchone():return c
        return w
    def raw(s,w):
        """-> (gloss, lemma) ignoring the learned list, or (None, lemma)."""
        w=strip(w)
        if not w or not s.db:return None,w
        if w not in s.cache:
            override=GLOSS_OVERRIDES.get((s.src,s.tgt),{}).get(w.lower())
            if not override and (c:=core(s.src,s.tgt).get(w.lower())) is not None:override=(c or None,s.lemma(w))   # core vocabulary, every pair
            if override:s.cache[w]=override;return override
            l=s.lemma(w);rows=s.db.execute('SELECT word,pos,tgt,prio FROM gloss WHERE word IN (?,?,?)',(l,w,w.lower())).fetchall()
            if s.tgt!='en':rows=[r for r in rows if r[3]<9]
            rank=s.db.execute('SELECT rank FROM freq WHERE word=?',(w.lower(),)).fetchone()
            r=pick_gloss(rows,w,rank[0] if rank else None)
            s.cache[w]=(s.short(r[2]) if r else None,l)
        return s.cache[w]
    @staticmethod
    def short(g,limit=18):  # 'house, building, home (in various phrases)' -> 'house, building'
        out=[]
        for part in re.split(r'[,;]',re.sub(r'\([^)]*\)','',g.split(';')[0])):
            part=part.strip()
            if part and len(', '.join(out+[part]))<=limit:out.append(part)
        return ', '.join(out) or g[:limit]
    def senses(s,w,limit=8):
        """-> [(pos, meanings)] for w's lemma, best first: the popup's instant offline answer. English fallbacks are marked."""
        g,l=s.raw(w)
        if not s.db:return []
        by={}
        for pos,tgt,prio in s.db.execute('SELECT pos,tgt,prio FROM gloss WHERE word IN (?,?) ORDER BY prio',(l,strip(w))):
            pos=(pos or '')+(' (en)' if prio>=9 and s.tgt!='en' else '')
            if tgt not in by.setdefault(pos,[]):by[pos].append(tgt)
        out=[(pos,' · '.join(v[:4])) for pos,v in by.items()][:limit]
        return out or ([('',g)] if g else [])
    def get(s,w,threshold=0):
        g,l=s.raw(w)
        if g is None or l in s.learned or l.lower()==g.lower():return None
        if threshold and s.db:
            r=s.db.execute('SELECT rank FROM freq WHERE word=?',(strip(w).lower(),)).fetchone()
            if r and r[0]<=threshold:return None
        return g
    def learn(s,lemma,flag=True):
        (s.learned.add if flag else s.learned.discard)(lemma);s.learned_file.write_text('\n'.join(sorted(s.learned))+'\n')

def pack_error(e):
    """Why a gloss pack did not arrive. A TEXT key when we have words for it, else the system's own message
    (same convention as every other error here: translate the frame, leave the exception text alone)."""
    if isinstance(e,urllib.error.HTTPError) and e.code==404:return 'pack_none_published'
    if isinstance(e,urllib.error.URLError):return f'network error ({e.reason})'
    return str(e)

GLOSS_OK='gloss_ok'
BANNER_STATES={'gloss_same_lang','gloss_unavailable','gloss_loading'}  # the rest are silent: nothing is wrong on screen
def gloss_state(beginner,book_lang,native_lang,gloss):
    """Beginner mode's gloss layer as a (message key, values) pair, so the UI can never claim glosses it isn't showing."""
    pair={'pair':f'{(book_lang or "?").upper()}→{native_lang.upper()}'}
    if not beginner:return('gloss_off',{})
    if not book_lang:return('gloss_no_book',{})
    if book_lang==native_lang:return('gloss_same_lang',{'lang':native_lang.upper()})
    if gloss is None or (gloss.src,gloss.tgt)!=(book_lang,native_lang):return('gloss_loading',dict(pair,progress=''))
    if gloss.db:return(GLOSS_OK,pair)
    if gloss.error:return('gloss_unavailable',dict(pair,error=gloss.error))
    return('gloss_loading',dict(pair,progress=gloss.progress))

# ---------------------------------------------------------------- widgets
class WordView(Gtk.TextView):
    """Read-only text showing words[a:b] with paragraph breaks; maps clicks back to word indices."""
    def __init__(s,win,**kw):
        super().__init__(editable=False,cursor_visible=False,wrap_mode=Gtk.WrapMode.WORD_CHAR,**kw)
        s.win=win;s.a=s.b=0;s.offs=[];s.buf=s.get_buffer()
        s.gtags={g:s.buf.create_tag('g_'+g) for g in 'mfn'}
        s.cur=s.buf.create_tag('cur');s.read=s.buf.create_tag('read');s.unk=s.buf.create_tag('unk',underline=Pango.Underline.SINGLE)
        s.buf.connect('mark-set',lambda b,it,m:m.get_name() in('insert','selection_bound') and s.selection_changed());s.follow=s.buf.create_mark('follow',s.buf.get_start_iter(),False)
        g=Gtk.GestureClick();g.connect('released',s.click);s.add_controller(g)
        g=Gtk.GestureClick(button=3);g.connect('pressed',lambda g,n,x,y:s.win.toggle_unknown(s.word_at(x,y)));s.add_controller(g)
    def render(s,a,b):
        bk=s.win.book;s.a,s.b=a,b;s.offs=[];parts=[];pos=0
        for i in range(a,b):
            if i>a and bk.is_para_start(i):parts.append('\n\n');pos+=2
            s.offs.append(pos);w=bk.words[i]+' ';parts.append(w);pos+=len(w)
        s.buf.set_text(''.join(parts));s.mark_unknown()
        if (gs:=s.win.genders()):
            for i in range(a,b):gs[i] and s.buf.apply_tag(s.gtags[gs[i]],*s.span(i))
    def span(s,i):
        b=s.buf;st=b.get_iter_at_offset(s.offs[i-s.a]);return st,b.get_iter_at_offset(s.offs[i-s.a]+len(s.win.book.words[i]))
    def mark_unknown(s,only=None):
        bk=s.win.book
        for i in range(s.a,s.b):
            l=bk.lemmas[i]
            if only is not None and l!=only:continue
            if l:(s.buf.apply_tag if s.win.is_unknown(l) else s.buf.remove_tag)(s.unk,*s.span(i))
    def word_at(s,x,y):
        if not s.offs:return None
        bx,by=s.window_to_buffer_coords(Gtk.TextWindowType.WIDGET,int(x),int(y));ok,it=s.get_iter_at_location(bx,by)
        return s.a+max(0,bisect.bisect_right(s.offs,it.get_offset())-1)
    def click(s,g,n,x,y):
        i=s.word_at(x,y)
        if i is None:return
        if n==2:s.win.lookup(i)
        elif not s.selected_text():s.win.goto(i,keep_playing=True)
    def selected_text(s):
        bounds=s.buf.get_selection_bounds()
        if not bounds:return ''
        a,b=bounds[-2:]
        return ' '.join(s.buf.get_text(a,b,False).split())
    def selection_changed(s,*_):
        text=s.selected_text()
        if text:s.win.set_selected_phrase(text,s)
        elif s.win.selection_owner is s:s.win.clear_selection(False)
    def clear_selection(s):
        it=s.buf.get_iter_at_mark(s.buf.get_insert());s.buf.select_range(it,it)
    def highlight(s,i,n,dim):
        b=s.buf;b.remove_tag(s.cur,b.get_start_iter(),b.get_end_iter());b.remove_tag(s.read,b.get_start_iter(),b.get_end_iter())
        if not(s.a<=i<s.b):return
        e=min(i+n-1,s.b-1);st=s.span(i)[0];en=s.span(e)[1]
        b.apply_tag(s.cur,st,en);dim and b.apply_tag(s.read,b.get_start_iter(),st)
        b.move_mark(s.follow,en);s.scroll_to_mark(s.follow,s.win.cfg['follow_margin'],False,0,0)  # scrolls only when the word leaves the middle band

class PageView(Gtk.Box):
    """Beginner mode: one page of words as widgets, one wrap box per paragraph, gloss label above each word."""
    def __init__(s,win):
        super().__init__(orientation=Gtk.Orientation.VERTICAL,spacing=24,margin_top=32,margin_bottom=32,margin_start=24,margin_end=24);s.win=win;s.a=s.b=0;s.cells=[];s.cur=set();s.sel=set();s.vadj=None
    def render(s,a,b):
        while (c:=s.get_first_child()):s.remove(c)
        bk,g,c=s.win.book,s.win.gloss,s.win.cfg;s.a,s.b=a,b;s.cells=[];s.cur=set();s.sel=set();fb=None
        for i in range(a,b):
            if fb is None or (i>a and bk.is_para_start(i)):fb=Adw.WrapBox(child_spacing=2,line_spacing=10,halign=Gtk.Align.START);s.append(fb)  # a real flow layout; Gtk.FlowBox is a grid
            full=s.gloss_full(i);cell=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,css_classes=['cell']);gl=Gtk.Label(label=s.gloss_for(i),tooltip_text=full or None,css_classes=['gloss']);wl=Gtk.Label(label=bk.words[i],css_classes=['w'])
            cell.append(gl);cell.append(wl);s.win.is_unknown(bk.lemmas[i]) and cell.add_css_class('unk');gs=s.win.genders();gs and gs[i] and cell.add_css_class('g-'+gs[i])
            k=Gtk.GestureClick();k.connect('released',lambda k,n,x,y,i=i:s.cell_click(n,i));cell.add_controller(k)
            k=Gtk.GestureClick(button=3);k.connect('pressed',lambda k,n,x,y,i=i:s.win.toggle_unknown(i));cell.add_controller(k)
            k=Gtk.GestureClick();k.connect('pressed',lambda k,n,x,y,i=i:(k.set_state(Gtk.EventSequenceState.CLAIMED),s.win.learn(i)));gl.add_controller(k)
            k=Gtk.GestureLongPress();k.connect('pressed',lambda k,x,y,i=i:(k.set_state(Gtk.EventSequenceState.CLAIMED),s.win.select_page_word(i,True)));cell.add_controller(k)
            s.cells.append(cell);fb.append(cell)
    def cell_click(s,n,i):
        if n==2:s.win.lookup(i)
        elif s.win.page_selection_anchor is not None:s.win.select_page_word(i)
        else:s.win.goto(i,keep_playing=True)
    def gloss_full(s,i):
        w=s.win.book.words[i];g=s.win.gloss and s.win.gloss.get(w,s.win.cfg['gloss_threshold'])
        return g or ''
    def gloss_for(s,i):
        """Prefer one complete meaning to a visually neat but misleading mid-word truncation."""
        w=s.win.book.words[i];g=s.gloss_full(i)
        if not g:return ''
        room=max(7,min(18,int(len(w)*2.1)+4));items=[x.strip() for x in g.split(',')];out=[]
        for x in items:
            if len(', '.join(out+[x]))<=room:out.append(x)
            else:break
        return ', '.join(out) or (items[0] if len(items[0])<=18 else items[0][:17]+'…')
    def refresh_gloss(s):
        for k,cell in enumerate(s.cells):
            gl=cell.get_first_child();gl.set_label(s.gloss_for(s.a+k));gl.set_tooltip_text(s.gloss_full(s.a+k) or None)
    def mark_unknown(s,only=None):
        for k,cell in enumerate(s.cells):
            l=s.win.book.lemmas[s.a+k]
            if only is None or l==only:(cell.add_css_class if s.win.is_unknown(l) else cell.remove_css_class)('unk')
    def highlight(s,i,n,dim):
        new={k for k in range(i-s.a,i+n-s.a) if 0<=k<len(s.cells)}
        for k in s.cur-new:s.cells[k].remove_css_class('cur')
        for k in new-s.cur:s.cells[k].add_css_class('cur')
        s.cur=new
        for k,cell in enumerate(s.cells):(cell.add_css_class if dim and k<i-s.a else cell.remove_css_class)('read')  # ponytail: 300 class updates per step, fine
        if new and s.vadj:
            cell=s.cells[min(new)];ok,r=cell.compute_bounds(s);page=s.vadj.get_page_size();v=s.vadj.get_value();m=page*s.win.cfg['follow_margin']
            if ok and (r.origin.y<v+m or r.origin.y+r.size.height>v+page-m):s.vadj.set_value(max(0,r.origin.y-page*0.35))
    def select_range(s,a,b):
        new={k for k in range(max(a,s.a)-s.a,min(b,s.b)-s.a)}
        for k in s.sel-new:s.cells[k].remove_css_class('sel')
        for k in new-s.sel:s.cells[k].add_css_class('sel')
        s.sel=new
    def clear_selection(s):s.select_range(0,0)

class Win(Adw.ApplicationWindow):
    def __init__(s,app,path):
        super().__init__(application=app,title='Speedready',default_width=1100,default_height=760,icon_name=APP_ID)
        s.cfg=read_config()
        s.pos=json.loads(POS_FILE.read_text()) if POS_FILE.exists() else {}
        s.bookmarks=json.loads(BOOKMARKS.read_text()) if BOOKMARKS.exists() else {}
        s.seen={l.split('\t')[1].lower() for l in VOCAB.read_text().splitlines() if '\t' in l and not l.startswith('#')} if VOCAB.exists() else set()
        s.unknown={w if ':' in w else 'de:'+w for w in UNKNOWN.read_text().split()} if UNKNOWN.exists() else set()
        s.book=None;s.i=0;s.timer=None;s.save_timer=None;s.playing=False;s.ra=False;s.token=0;s.dict=Dict();s.tts=TTS();s.gloss=None;s.lex=None;s.lex_senses=[];s.beginner_row=None;s.req=0;s.resume=False;s.css=Gtk.CssProvider()
        s.session=None                     # the run between play and stop, for reading_session_completed
        s.ph=posthog and posthog.configure(DIR/'analytics.json',VERSION,platform='linux',
            locale=lambda:s.cfg.get('ui_lang','en'),is_enabled=lambda:s.cfg.get('analytics',True))
        s.ph and s.ph.track('app_opened')
        s.selection_text='';s.selection_owner=None;s.page_selection_anchor=None
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(),s.css,Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.PREFER_DARK)
        # header
        hb=Adw.HeaderBar();s.prog=Adw.WindowTitle();hb.set_title_widget(s.prog);s.tip_widgets={}
        def B(icon,tip,cb):
            b=Gtk.Button(icon_name=icon,tooltip_text=s.t(tip));b.connect('clicked',lambda *_:cb());b.set_focus_on_click(False);s.tip_widgets[tip]=b;return b
        s.openbtn=B('document-open-symbolic','open',s.open);hb.pack_start(s.openbtn)
        s.librarybtn=B('document-open-recent-symbolic','library',s.library);hb.pack_start(s.librarybtn);s.playbtn=B('media-playback-start-symbolic','play',s.toggle);hb.pack_start(s.playbtn)
        s.modebtn=Gtk.Button(tooltip_text=s.t('mode'));s.tip_widgets['mode']=s.modebtn;s.modebtn.set_focus_on_click(False);s.modebtn.connect('clicked',lambda *_:s.toggle_mode());hb.pack_start(s.modebtn)
        s.chunk=Gtk.SpinButton.new_with_range(1,8,1);s.chunk.set_tooltip_text(s.t('words_step'));s.tip_widgets['words_step']=s.chunk;s.chunk.connect('value-changed',lambda w:s.reading_pref_changed('chunk',int(w.get_value())));hb.pack_start(s.chunk)
        s.wpm=Gtk.SpinButton.new_with_range(50,1500,5);s.wpm.set_increments(5,25);s.wpm.set_tooltip_text(s.t('speed'));s.tip_widgets['speed']=s.wpm;s.wpm.set_width_chars(5)
        s.wpm.connect('value-changed',lambda w:s.reading_pref_changed('wpm',int(w.get_value())));hb.pack_start(s.wpm);hb.pack_start(Gtk.Label(label='wpm',css_classes=['dim-label']))
        s.chapters=Gtk.ListBox(css_classes=['navigation-sidebar','chapters'],selection_mode=Gtk.SelectionMode.SINGLE);s.chapters.connect('row-activated',lambda lb,row:(s.split.set_show_sidebar(False),s.goto(row.idx,keep_playing=True)))
        s.chapbtn=B('view-list-symbolic','chapters',lambda:s.split.set_show_sidebar(not s.split.get_show_sidebar()))
        menu=Gio.Menu();menu.append(s.t('settings'),'win.settings');menu.append(s.t('shortcuts'),'win.shortcuts');menu.append(s.t('about'),'win.about');menu.append(s.t('support'),'win.support')
        s.menubtn=Gtk.MenuButton(icon_name='open-menu-symbolic',tooltip_text=s.t('menu'),menu_model=menu);s.menubtn.set_focus_on_click(False)
        s.tip_widgets['menu']=s.menubtn;s.menu_model=menu;hb.pack_end(s.menubtn)
        for _n,_f in(('settings',s.settings),('shortcuts',s.shortcuts),('about',s.about),('support',s.support)):
            _a=Gio.SimpleAction.new(_n,None);_a.connect('activate',lambda a,p,f=_f:f());s.add_action(_a)
        s.fullbtn=B('view-fullscreen-symbolic','fullscreen',s.toggle_full);hb.pack_end(s.fullbtn);hb.pack_end(s.chapbtn)
        s.bookmarksbtn=B('user-bookmarks-symbolic','bookmarks',s.bookmarks_dialog);hb.pack_end(s.bookmarksbtn);s.bookmarkbtn=B('non-starred-symbolic','bookmark',s.toggle_bookmark);hb.pack_end(s.bookmarkbtn)
        s.rabtn=Gtk.ToggleButton(icon_name='audio-speakers-symbolic',tooltip_text=s.t('read_along'));s.tip_widgets['read_along']=s.rabtn;s.rabtn.set_focus_on_click(False);s.rabtn.connect('toggled',lambda b:s.set_ra(b.get_active()));hb.pack_end(s.rabtn)
        s.speakbtn=B('audio-volume-high-symbolic','speak',s.speak);hb.pack_end(s.speakbtn)
        # body
        s.pacer=WordView(s,left_margin=48,right_margin=48,top_margin=32,bottom_margin=32,pixels_below_lines=6,css_classes=['pacer'])
        sw=Adw.Clamp(child=Gtk.ScrolledWindow(child=s.pacer,hscrollbar_policy=Gtk.PolicyType.NEVER),maximum_size=900,tightening_threshold=700,vexpand=True)
        s.cv=Gtk.DrawingArea(vexpand=True);s.cv.set_draw_func(s.draw_word)
        g=Gtk.GestureClick();g.connect('pressed',lambda *_:s.lookup(s.i));s.cv.add_controller(g)
        s.ctx=WordView(s,left_margin=24,right_margin=24,top_margin=12,bottom_margin=12,css_classes=['ctx']);s.ctx.set_size_request(-1,130)
        rsvp=Gtk.Box(orientation=Gtk.Orientation.VERTICAL);rsvp.append(s.cv);rsvp.append(s.ctx)
        s.page=PageView(s);psw=Gtk.ScrolledWindow(child=Adw.Clamp(child=s.page,maximum_size=900,tightening_threshold=700),hscrollbar_policy=Gtk.PolicyType.NEVER,vexpand=True);s.page.vadj=psw.get_vadjustment()
        s.stack=Gtk.Stack(transition_type=Gtk.StackTransitionType.CROSSFADE);s.stack.add_named(sw,'pacer');s.stack.add_named(rsvp,'rsvp');s.stack.add_named(psw,'page')
        s.pbar=Gtk.ProgressBar(css_classes=['osd'])
        side=Gtk.ScrolledWindow(child=s.chapters,hscrollbar_policy=Gtk.PolicyType.NEVER);side.set_size_request(320,-1)
        s.split=Adw.OverlaySplitView(content=s.stack,sidebar=side,collapsed=True,show_sidebar=False,max_sidebar_width=460,sidebar_width_fraction=0.35)
        s.sel_label=Gtk.Label(xalign=0,ellipsize=Pango.EllipsizeMode.END,hexpand=True)
        actions=Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL,spacing=8,margin_start=12,margin_end=12,margin_top=8,margin_bottom=8,css_classes=['selection-bar'])
        actions.append(s.sel_label)
        for provider in ('DeepL','Google'):
            b=Gtk.Button(label=provider,css_classes=['suggested-action'] if provider=='DeepL' else []);b.connect('clicked',lambda *_,p=provider.lower():s.translate_selection(p));actions.append(b)
        s.sel_close=Gtk.Button(icon_name='window-close-symbolic',tooltip_text=s.t('cancel_selection'));s.sel_close.connect('clicked',lambda *_:s.clear_selection());actions.append(s.sel_close)
        s.sel_revealer=Gtk.Revealer(child=actions,transition_type=Gtk.RevealerTransitionType.SLIDE_UP,reveal_child=False)
        bottom=Gtk.Box(orientation=Gtk.Orientation.VERTICAL);bottom.append(s.sel_revealer);bottom.append(s.pbar)
        s.banner=Adw.Banner(revealed=False)  # beginner mode's gloss layer failing silently is what this is for
        s.banner.connect('button-clicked',lambda *_:s.settings())
        s.tv=Adw.ToolbarView(content=s.split,top_bar_style=Adw.ToolbarStyle.FLAT);s.tv.add_top_bar(hb);s.tv.add_top_bar(s.banner);s.tv.add_bottom_bar(bottom);s.set_content(s.tv)
        # dictionary popup
        s.pop=Adw.Dialog(content_width=560,content_height=440,follows_content_size=False);s.pop.connect('closed',lambda *_:s.resume and s.play())
        s.pop_title=Adw.WindowTitle();hb2=Adw.HeaderBar(title_widget=s.pop_title)
        s.dict_buttons=[]
        for icon,tip,cb in(('web-browser-symbolic','web_dictionary',s.webdict),('audio-volume-high-symbolic','pronounce',lambda:s.say(s.word))):
            b=Gtk.Button(icon_name=icon,tooltip_text=s.t(tip));b.connect('clicked',lambda *_,cb=cb:cb());hb2.pack_end(b);s.dict_buttons.append((b,tip))
        s.unkbtn=Gtk.ToggleButton(label=s.t('unknown'));s.unkbtn.connect('toggled',lambda b:s.set_unknown(s.lemma,b.get_active()));hb2.pack_start(s.unkbtn)
        s.learnbtn=Gtk.ToggleButton(label=s.t('learned'),visible=False);s.learnbtn.connect('toggled',lambda b:s.gloss and s.set_learned(s.gloss.raw(s.word)[1],b.get_active()));hb2.pack_start(s.learnbtn)
        s.defn=Gtk.TextView(editable=False,cursor_visible=False,wrap_mode=Gtk.WrapMode.WORD_CHAR,left_margin=20,right_margin=20,top_margin=12,bottom_margin=12,css_classes=['defn'])
        db=s.defn.get_buffer();s.tag_src=db.create_tag('src')
        pv=Adw.ToolbarView(content=Gtk.ScrolledWindow(child=s.defn,hscrollbar_policy=Gtk.PolicyType.NEVER));pv.add_top_bar(hb2);s.pop.set_child(pv)
        drop=Gtk.DropTarget.new(Gdk.FileList,Gdk.DragAction.COPY)   # drag books straight onto the window
        drop.connect('drop',lambda _t,v,_x,_y:bool(s.add_books([f.get_path() for f in v.get_files()])) or True)
        s.add_controller(drop)
        k=Gtk.EventControllerKey();k.connect('key-pressed',s.key);s.add_controller(k)
        s.connect('close-request',lambda *_:s.closing())
        s.apply()
        path=path or s.pos.get('_last');path and Path(path).exists() and s.load(path)
        if not s.book and s.cfg['onboarded']:GLib.idle_add(s.library)
        if not s.cfg['onboarded'] and not os.environ.get('SPEEDREADY_SKIP_ONBOARDING'):GLib.idle_add(s.onboarding)
        if os.environ.get('SPEEDREADY_SHOT'):GLib.timeout_add(1500,s.shot)  # dev: render the window to a png
    def shot(s):
        sn=Gtk.Snapshot();Gtk.WidgetPaintable.new(s).snapshot(sn,s.get_width(),s.get_height());node=sn.to_node()
        if node:
            s.get_native().get_renderer().render_texture(node,None).save_to_png(os.environ['SPEEDREADY_SHOT'])
            if os.environ.get('SPEEDREADY_SHOT_EXIT'):GLib.idle_add(s.get_application().quit)
        return node is None

    # ---- language / onboarding
    def t(s,key,/,**values):return tr(s.cfg.get('ui_lang','en'),key,**values)
    def genders(s):return s.book and s.book.lang=='de' and s.cfg['noun_gender'] and s.book.genders
    def write_cfg(s):atomic_text(CFG_FILE,json.dumps(s.cfg,indent=1,ensure_ascii=False))
    def refresh_ui_text(s):
        for key,w in s.tip_widgets.items():w.set_tooltip_text(s.t(key))
        for b,key in s.dict_buttons:b.set_tooltip_text(s.t(key))
        s.sel_close.set_tooltip_text(s.t('cancel_selection'));s.unkbtn.set_label(s.t('unknown'));s.learnbtn.set_label(s.t('learned'));s.set_mode(s.cfg['mode'])
        s.menu_model.remove_all()            # menu labels are translated too
        for key in('settings','shortcuts','about','support'):s.menu_model.append(s.t(key),'win.'+key)
        s.update_banner();s.show()
    def onboarding(s):
        """First run: pick a language. A list, not a dropdown - a ComboRow popup is clipped inside a dialog."""
        d=Adw.Dialog(title='Speedready',content_width=460,content_height=680,can_close=False)  # first run must pick a language
        box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=14,margin_top=30,margin_bottom=24,margin_start=26,margin_end=26)
        ic=Gtk.Image.new_from_icon_name(APP_ID);ic.set_pixel_size(72);box.append(ic)
        box.append(Gtk.Label(label='Welcome to Speedready',wrap=True,justify=Gtk.Justification.CENTER,css_classes=['title-2']))
        box.append(Gtk.Label(label='Read in another language without losing the flow.\nPick the language you already speak.',
                             wrap=True,justify=Gtk.Justification.CENTER,css_classes=['dim-label']))
        lb=Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE,css_classes=['boxed-list'])
        current=s.cfg.get('native_lang') or system_lang()
        for code,name in LANGUAGES:
            r=Adw.ActionRow(title=name,subtitle=code.upper(),activatable=True);r.code=code
            if code==current:r.add_suffix(Gtk.Image.new_from_icon_name('object-select-symbolic'))
            lb.append(r)
        lb.select_row(lb.get_row_at_index(next((i for i,(c,_) in enumerate(LANGUAGES) if c==current),0)))
        sw=Gtk.ScrolledWindow(child=lb,vexpand=True,hscrollbar_policy=Gtk.PolicyType.NEVER,min_content_height=300)
        box.append(sw)
        box.append(Gtk.Label(label='This sets the interface and the language words are translated into.',
                             wrap=True,justify=Gtk.Justification.CENTER,css_classes=['dim-label','caption']))
        go=Gtk.Button(label='Continue',halign=Gtk.Align.CENTER,css_classes=['suggested-action','pill'])
        def done(*_):
            row=lb.get_selected_row()
            code=row.code if row else current
            s.cfg.update(native_lang=code,ui_lang=code if code in TEXT else 'en',onboarded=True)
            s.write_cfg();s.setup_gloss();s.refresh_ui_text();d.force_close()  # close() is a no-op while can-close is false
            s.ph and s.ph.track('onboarding_completed')
        go.connect('clicked',done);lb.connect('row-activated',done)
        box.append(go);d.set_child(box);d.present(s);return False

    # ---- about / shortcuts
    def about(s):
        d=Adw.AboutDialog(application_name='Speedready',application_icon=APP_ID,version=VERSION,
            developer_name='cYoren',license_type=Gtk.License.AGPL_3_0,
            comments=s.t('about_comments'),
            website='https://github.com/cYoren/speedready',
            issue_url='https://github.com/cYoren/speedready/issues',
            support_url='https://ko-fi.com/gustvmar')
        d.add_link('GitHub Sponsors','https://github.com/sponsors/cYoren')
        d.add_credit_section('Data',['Wiktionary via kaikki.org','hermitdave/FrequencyWords'])
        d.add_credit_section('Speech',['Piper (rhasspy)'])
        d.present(s)
    def support(s):
        Gtk.UriLauncher(uri='https://ko-fi.com/gustvmar').launch(s,None,None)
    def shortcuts(s):
        items=[('Reading',[('space','Play / pause'),('Left Right','Skip ten words'),('Page_Up Page_Down','Skip a page'),
                           ('Up Down','Speed'),('bracketleft bracketright','Words per step'),('m','Pacer or RSVP'),('r','Replay sentence')]),
               ('Words',[('d','Define the current word'),('p','Speak from here'),('a','Read along')]),
               ('Navigation',[('c','Chapters'),('b','Bookmark'),('<shift>b','Bookmarks'),('o','Open a book'),('l','Library'),
                              ('s','Settings'),('F11','Fullscreen'),('<ctrl>question','This list')])]
        if hasattr(Adw,'ShortcutsDialog'):
            d=Adw.ShortcutsDialog()
            for name,rows in items:
                sec=Adw.ShortcutsSection(title=name)
                for accel,title in rows:sec.add(Adw.ShortcutsItem(title=title,accelerator=accel))
                d.add(sec)
            d.present(s);return
        d=Adw.Dialog(title='Keyboard Shortcuts',content_width=460,content_height=620)  # older libadwaita
        page=Adw.PreferencesPage()
        for name,rows in items:
            g=Adw.PreferencesGroup(title=name);page.add(g)
            for accel,title in rows:g.add(Adw.ActionRow(title=title,subtitle=accel.replace('<ctrl>','Ctrl+').replace('<shift>','Shift+')))
        tv=Adw.ToolbarView(content=Gtk.ScrolledWindow(child=page));tv.add_top_bar(Adw.HeaderBar());d.set_child(tv);d.present(s)

    # ---- phrase selection / translation
    def set_selected_phrase(s,text,owner):
        text=' '.join(text.split())
        if not text:return
        if s.playing:s.stop()
        if s.selection_owner is not owner and s.selection_owner and hasattr(s.selection_owner,'clear_selection'):s.selection_owner.clear_selection()
        s.selection_text=text;s.selection_owner=owner;s.sel_label.set_label(text);s.sel_label.set_tooltip_text(text);s.sel_revealer.set_reveal_child(True)
    def clear_selection(s,clear_owner=True):
        owner=s.selection_owner;s.selection_text='';s.selection_owner=None;s.page_selection_anchor=None;s.sel_revealer.set_reveal_child(False)
        if clear_owner and owner and hasattr(owner,'clear_selection'):owner.clear_selection()
        s.page.clear_selection()
    def select_page_word(s,i,start=False):
        if not s.book:return
        if start or s.page_selection_anchor is None:s.page_selection_anchor=i
        a,b=sorted((s.page_selection_anchor,i));s.page.select_range(a,b+1);s.set_selected_phrase(' '.join(s.book.words[a:b+1]),s.page)
    def translation_url(s,provider,text):
        return make_translation_url(provider,text,s.book.lang if s.book else 'auto',s.cfg.get('native_lang') or system_lang())
    def translate_selection(s,provider):
        if not s.selection_text:return s.status(s.t('select_phrase'))
        s.cfg['translate_provider']=provider;s.write_cfg()
        try:Gtk.UriLauncher(uri=s.translation_url(provider,s.selection_text)).launch(s,None,None)
        except Exception as e:s.status(s.t('translation_failed',error=e))

    # ---- theme / layout
    def reading_pref_changed(s,key,value):
        if s.cfg.get(key)==value:return
        s.cfg[key]=value;s.write_cfg();s.save_later()
    def apply(s):
        c=s.cfg
        s.css.load_from_string(f'''
        window.background{{background-color:{c['bg']};color:{c['fg']};}}
        textview,textview text{{background-color:transparent;color:{c['fg']};}}
        .pacer{{font-family:"{c['font_text']}";font-size:{c['text_size']}px;}}
        .ctx,.defn{{font-family:"{c['font_text']}";font-size:{c['text_size']-3}px;}}
        .ctx text{{background-color:{c['panel']};}}
        progressbar trough{{min-height:3px;background-color:{c['panel']};}}progressbar progress{{min-height:3px;background-color:{c['accent']};}}
        .chapters label{{font-family:"{c['font_text']}";font-size:{c['text_size']-2}px;}}
        .cell{{padding:2px 5px;border-radius:8px;}}.cell label.w{{font-family:"{c['font_text']}";font-size:{c['text_size']}px;}}
        .cell label.gloss{{font-family:"{c['font_text']}";font-size:{max(9,c['text_size']-7)}px;color:{c['gloss']};opacity:.82;min-height:{c['text_size']-3}px;}}
        .cell.g-m label.w{{color:{c['masculine']};}}.cell.g-f label.w{{color:{c['feminine']};}}.cell.g-n label.w{{color:{c['neuter']};}}
        .cell.cur{{background-color:{c['highlight']};}}.cell.sel{{outline:2px solid {c['accent']};outline-offset:-1px;background-color:{c['panel']};}}.cell.read label.w{{color:{c['dim']};}}.cell.unk label.w{{text-decoration-line:underline;text-decoration-color:{c['unknown']};}}
        .selection-bar{{background-color:{c['panel']};border-top:1px solid alpha({c['fg']},.12);}}
        headerbar{{background-color:transparent;}}''')
        for t in(s.pacer,s.ctx):
            for g,key in(('m','masculine'),('f','feminine'),('n','neuter')):t.gtags[g].set_property('foreground',c[key])
        for t in(s.pacer,s.ctx):t.cur.set_property('background',c['highlight']);t.read.set_property('foreground',c['dim']);t.unk.set_property('underline-rgba',Gdk.RGBA(*[int(c['unknown'][i:i+2],16)/255 for i in(1,3,5)],1))
        s.tag_src.set_property('foreground',c['dim'])
        s.wpm.set_value(c['wpm']);s.chunk.set_value(c['chunk']);s.set_mode(c['mode'])
    def set_mode(s,m):
        changed=s.cfg.get('mode')!=m;s.cfg['mode']=m;s.modebtn.set_label(s.t('pacer') if m=='pacer' else s.t('rsvp'));s.stack.set_visible_child_name('page' if m=='pacer' and s.cfg['beginner'] else m);s.pacer.a=s.pacer.b=0;s.page.a=s.page.b=0;s.show()
        if changed:s.write_cfg();s.save_later()
    def toggle_mode(s):s.set_mode('rsvp' if s.cfg['mode']=='pacer' else 'pacer')
    def toggle_full(s):s.unfullscreen() if s.is_fullscreen() else s.fullscreen()
    def key(s,ctl,kv,code,state):
        if isinstance(s.get_focus(),Gtk.Text) or state&(Gdk.ModifierType.CONTROL_MASK|Gdk.ModifierType.ALT_MASK):return False
        K=Gdk;big=25 if state&Gdk.ModifierType.SHIFT_MASK else 5
        if kv in(K.KEY_b,K.KEY_B):
            (s.bookmarks_dialog if state&Gdk.ModifierType.SHIFT_MASK else s.toggle_bookmark)();return True
        acts={K.KEY_space:s.toggle,K.KEY_Left:lambda:s.jump(-10),K.KEY_Right:lambda:s.jump(10),K.KEY_Up:lambda:s.wpm.set_value(s.cfg['wpm']+big),K.KEY_Down:lambda:s.wpm.set_value(s.cfg['wpm']-big),
              K.KEY_Page_Down:lambda:s.jump(s.cfg['page_words']),K.KEY_Page_Up:lambda:s.jump(-s.cfg['page_words']),
              K.KEY_bracketleft:lambda:s.chunk.set_value(s.cfg['chunk']-1),K.KEY_bracketright:lambda:s.chunk.set_value(s.cfg['chunk']+1),K.KEY_m:s.toggle_mode,K.KEY_r:s.replay,
              K.KEY_d:lambda:s.lookup(s.i),K.KEY_p:s.speak,K.KEY_a:lambda:s.rabtn.set_active(not s.ra),K.KEY_c:lambda:s.split.set_show_sidebar(not s.split.get_show_sidebar()),K.KEY_o:s.open,K.KEY_l:s.library,K.KEY_s:s.settings,K.KEY_F11:s.toggle_full,K.KEY_Escape:lambda:(s.tts.stop_audio(),s.unfullscreen())}
        if kv in acts:acts[kv]();return True
        return False

    # ---- book
    def book_filter(s):
        f=Gtk.FileFilter();f.set_name('Books');f.add_pattern('*.epub');f.add_pattern('*.txt');return f
    def open(s):
        """Pick several at once: the rest join the library instead of being forgotten."""
        d=Gtk.FileDialog(default_filter=s.book_filter())
        def done(d,r):
            try:files=d.open_multiple_finish(r)
            except GLib.Error:return                      # dismissed
            s.add_books([files.get_item(i).get_path() for i in range(files.get_n_items())])
        d.open_multiple(s,None,done)
    def add_books(s,paths):
        """Register every path, open the first. Nothing is parsed here - a row only needs its filename,
        and the word count arrives the first time the book is actually read."""
        paths=[p for p in paths if p and Path(p).suffix.lower() in('.epub','.txt')]
        if not paths:return s.status(s.t('not_a_book'))
        for p in paths:
            key=str(Path(p).expanduser().resolve())
            if key not in s.pos:s.pos[key]={'position':0,'title':book_title(p),'read_at':time.time()}
            s.ph and s.ph.track('book_imported',format=Path(p).suffix.lower().lstrip('.'))   # the format, never the title
        s.load(paths[0])
        if len(paths)>1:s.status(s.t('books_added',count=len(paths)))
    def library(s):
        d=Adw.Dialog(title=s.t('library_title'),content_width=620,content_height=560,follows_content_size=False)
        hb=Adw.HeaderBar();add=Gtk.Button(label=s.t('add_books'),css_classes=['suggested-action']);hb.pack_start(add)
        box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=12,margin_top=12,margin_bottom=18,margin_start=18,margin_end=18)
        lb=Gtk.ListBox(css_classes=['boxed-list'],selection_mode=Gtk.SelectionMode.NONE);empty=Gtk.Label(css_classes=['dim-label'],margin_top=40,wrap=True)
        if s.book:
            lang=Gtk.Entry(text=s.book.lang,placeholder_text=s.t('language_code'))
            langrow=Adw.ActionRow(title=s.t('book_language'));langrow.add_suffix(lang);box.append(langrow)
            def set_language(*_):
                code=lang_code(lang.get_text())
                if lang.get_text().strip() and not code:return s.status(s.t('language_code'))
                s.book.lang=code;s.book.lemmas=[lemma_of(w,code) for w in s.book.words];s.book.genders=gender.genders(s.book.words,gender_data(),s.book.para_start) if code=='de' else None
                s.pacer.set_direction(Gtk.TextDirection.RTL if rtl(code) else Gtk.TextDirection.LTR);s.page.set_direction(s.pacer.get_direction());s.setup_gloss();s.page.b=0;s.show();s.save()
            lang.connect('activate',set_language)
        box.append(lb);box.append(empty);view=Adw.ToolbarView(content=box);view.add_top_bar(hb);d.set_child(view)
        def refresh(*_):
            lb.remove_all();books=library_entries(s.pos);empty.set_label(s.t('no_books'));empty.set_visible(not books)
            for path,st in books:
                here=Path(path).exists();n=st.get('n') or 0;i=st.get('position',0)
                sub=s.t('gone') if not here else s.t('percent_read',percent=int(i*100/n)) if n else s.t('not_started')
                row=Adw.ActionRow(title=html.escape(st.get('title') or Path(path).name),subtitle=sub,activatable=here,tooltip_text=path)
                if not here:row.add_css_class('dim-label')
                row.connect('activated',lambda _r,p=path:(d.close(),s.load(p)))
                rm=Gtk.Button(icon_name='edit-delete-symbolic',tooltip_text=s.t('remove_from_library'),valign=Gtk.Align.CENTER)
                def forget(*_,p=path):s.remove_library_entry(p);refresh()
                rm.connect('clicked',forget);row.add_suffix(rm);lb.append(row)
        def pick(*_):
            fd=Gtk.FileDialog(default_filter=s.book_filter())
            def done(fd,r):
                try:files=fd.open_multiple_finish(r)
                except GLib.Error:return
                d.close();s.add_books([files.get_item(i).get_path() for i in range(files.get_n_items())])
            fd.open_multiple(d,None,done)
        add.connect('clicked',pick)
        discover=Gtk.Button(label=s.t('discover'));hb.pack_end(discover);discover.connect('clicked',lambda *_:(d.close(),s.discover_books()))
        refresh();d.present(s)
    def remove_library_entry(s,path):
        if s.book and s.book_key()==path:
            s.stop();s.book=None;s.gloss=None
            for view in (s.pacer,s.ctx):view.a=view.b=0;view.buf.set_text('')
            s.page.a=s.page.b=0;s.page.cells=[];s.page.cur=set();s.page.sel=set()
            while (child:=s.page.get_first_child()):s.page.remove(child)
            s.chapters.remove_all();s.chapbtn.set_sensitive(False)
            s.set_title('Speedready');s.prog.set_title('Speedready');s.prog.set_subtitle('');s.pbar.set_fraction(0);s.cv.queue_draw()
            s.update_banner()
        s.pos.pop(path,None)
        if s.pos.get('_last')==path:s.pos.pop('_last',None)
        s.save()

    def discover_books(s):
        d=Adw.Dialog(title=s.t('discover'),content_width=640,content_height=650,follows_content_size=False)
        hb=Adw.HeaderBar();box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=12,margin_start=18,margin_end=18,margin_top=12,margin_bottom=18)
        query=Gtk.SearchEntry(placeholder_text=s.t('catalog_query'),hexpand=True)
        language=Gtk.DropDown(model=Gtk.StringList.new([s.t('all_languages')]))
        controls=Gtk.Box(spacing=8);controls.append(query);controls.append(language);box.append(controls)
        status=Gtk.Label(label=s.t('catalog_loading'),wrap=True,xalign=0);box.append(status)
        lb=Gtk.ListBox(css_classes=['boxed-list'],selection_mode=Gtk.SelectionMode.NONE);scroll=Gtk.ScrolledWindow(vexpand=True,child=lb,min_content_height=200);box.append(scroll)
        more=Gtk.Button(label=s.t('more_books'),visible=False);box.append(more)
        link=Gtk.Entry(placeholder_text=s.t('book_url'));box.append(link)
        getlink=Gtk.Button(label=s.t('download_read'));box.append(getlink)
        sources=Gtk.FlowBox(selection_mode=Gtk.SelectionMode.NONE,column_spacing=12,row_spacing=6)
        for name,url in [('Standard Ebooks','https://standardebooks.org/ebooks'),('Wikisource','https://wikisource.org/'),('Open Book Publishers','https://www.openbookpublishers.com/')]:sources.append(Gtk.LinkButton(uri=url,label=name))
        box.append(sources);box.append(Gtk.Label(label=s.t('catalog_rights'),wrap=True,xalign=0,css_classes=['dim-label']))
        view=Adw.ToolbarView(content=box);view.add_top_bar(hb);d.set_child(view)
        codes=[''];matches=[];offset=0;busy=False;alive=True
        def closed(*_):
            nonlocal alive
            alive=False
        d.connect('closed',closed)
        def busy_ui(value):
            nonlocal busy
            busy=value
            for widget in (query,language,getlink,lb,more):widget.set_sensitive(not value)
        def acquire(book=None,url=None):
            if busy:return
            busy_ui(True);status.set_label(s.t('downloading'))
            def finish(path,error):
                if not alive:return
                busy_ui(False)
                if error:status.set_label(s.t('download_error')+' '+error)
                else:
                    d.close();s.load(str(path))
                    if book and s.book:
                        s.book.lang=s.book.lang or (lang_code(book[3][0]) if book[3] else '');s.book.lemmas=[lemma_of(w,s.book.lang) for w in s.book.words];s.setup_gloss();s.save()
            def work():
                try:path=bookcatalog.download(book_id=book[0] if book else None,url=url);error=None
                except Exception as e:path=None;error=str(e)
                GLib.idle_add(finish,path,error)
            threading.Thread(target=work,daemon=True).start()
        def page(*_):
            nonlocal offset
            for b in matches[offset:offset+24]:
                row=Adw.ActionRow(title=html.escape(b[1]),subtitle=html.escape(b[2]+' · '+', '.join(b[3])))
                row.set_title_lines(2);row.set_subtitle_lines(2)
                button=Gtk.Button(label=s.t('download'),valign=Gtk.Align.CENTER);button.connect('clicked',lambda _,b=b:acquire(b));row.add_suffix(button);lb.append(row)
            offset+=24;more.set_visible(offset<len(matches))
        def search(*_):
            nonlocal matches,offset
            if busy:return
            matches=bookcatalog.search(query.get_text(),codes[language.get_selected()]);offset=0;lb.remove_all();page();status.set_label(s.t('catalog_count',count=len(matches)))
        def ready(error=None):
            if not alive:return
            busy_ui(False)
            if error:status.set_label(s.t('catalog_error')+' '+error);return
            names=bookcatalog.books();codes.extend(sorted({l for b in names for l in b[3]}))
            language.set_model(Gtk.StringList.new([s.t('all_languages')]+[bookcatalog.LANGUAGE_NAMES.get(c,c) for c in codes[1:]]))
            query.connect('search-changed',search);language.connect('notify::selected',search);search()
        def preload():
            try:bookcatalog.books();error=None
            except Exception as e:error=str(e)
            GLib.idle_add(ready,error)
        more.connect('clicked',page);getlink.connect('clicked',lambda *_:acquire(url=link.get_text().strip()))
        busy_ui(True);threading.Thread(target=preload,daemon=True).start();d.present(s)

    def load(s,p):
        s.stop()
        try:book=Book(p,s.cfg['txt_lang'])
        except Exception as e:return s.status(s.t('could_not_open',error=e))
        if not book.n:return s.status(s.t('no_text'))
        s.book=book
        key=s.book_key();state=normalize_book_state(s.pos.get(key,s.pos.get(s.book.name,0)))
        if 'lang' in state:
            s.book.lang=state['lang'];s.book.lemmas=[lemma_of(w,s.book.lang) for w in s.book.words]
            s.book.genders=gender.genders(s.book.words,gender_data(),s.book.para_start) if s.book.lang=='de' else None
        for k in BOOK_PREFS:
            if k in state:s.cfg[k]=state[k]
        if state.get('clean')!=CLEAN:   # saved against the uncleaned word list: move it (and the bookmarks) once
            state['position']=s.book.remap(state.get('position',0))
            for m in s.bookmarks.get(key,[]):m['i']=s.book.remap(m['i'])
            key in s.bookmarks and s.write_bookmarks()
        if 'n' not in state and not state.get('position'):state['position']=s.book.start()   # never read: skip the front matter
        s.pacer.set_direction(Gtk.TextDirection.RTL if rtl(s.book.lang) else Gtk.TextDirection.LTR)
        s.page.set_direction(s.pacer.get_direction())
        s.i=min(state.get('position',0),s.book.n-1);s.ra=bool(state.get('read_along',False));s.pos['_last']=p;s.set_title(f'Speedready · {s.book.title}');s.pacer.a=s.pacer.b=0
        s.chapters.remove_all()
        for t,i in s.book.chapters:row=Gtk.ListBoxRow(child=Gtk.Label(label=t,xalign=0,wrap=True,margin_start=10,margin_end=10,margin_top=6,margin_bottom=6));row.idx=i;s.chapters.append(row)
        s.chapbtn.set_sensitive(bool(s.book.chapters));s.wpm.set_value(s.cfg['wpm']);s.chunk.set_value(s.cfg['chunk']);s.setup_gloss();s.rabtn.set_active(s.ra);s.set_mode(s.cfg['mode']);s.show();s.save();GLib.idle_add(s.restore_position_view)
    def setup_gloss(s):
        want=s.cfg['beginner'] and s.book and s.book.lang!=s.cfg['native_lang']
        if want and not(s.gloss and (s.gloss.src,s.gloss.tgt)==(s.book.lang,s.cfg['native_lang'])):s.gloss=Gloss(s.book.lang,s.cfg['native_lang'],s.status,s.gloss_changed)
        if not want:s.gloss=None
        s.update_banner()
    def gloss_changed(s):
        s.page.refresh_gloss();s.update_banner();s.show();return False   # idle_add callback: False = do not repeat
    def gloss_message(s):
        """-> (state key, translated message). The one place the UI is told what beginner mode is really doing."""
        key,values=gloss_state(s.cfg['beginner'],s.book.lang if s.book else None,s.cfg['native_lang'],s.gloss)
        if values.get('error') in TEXT['en']:values=dict(values,error=s.t(values['error']))  # a key, not a system message
        return key,s.t(key,**values)
    def update_banner(s):
        key,msg=s.gloss_message()
        s.banner.set_title(msg);s.banner.set_button_label('' if key=='gloss_loading' else s.t('open_settings'))
        s.banner.set_revealed(key in BANNER_STATES)
        if s.beginner_row:
            s.beginner_row.set_subtitle(msg)
            (s.beginner_row.add_css_class if key=='gloss_unavailable' else s.beginner_row.remove_css_class)('error')
    def status(s,msg):GLib.idle_add(s.prog.set_subtitle,msg)
    def book_key(s):return str(Path(s.book.path).expanduser().resolve()) if s.book else ''
    def save_later(s):
        if s.book and s.save_timer is None:s.save_timer=GLib.timeout_add(800,s.flush_position)
    def flush_position(s):
        s.save_timer=None
        if s.book:
            state={'position':s.i,**{k:s.cfg[k] for k in BOOK_PREFS},'lang':s.book.lang,'read_along':s.ra,'n':s.book.n,'title':s.book.title,'read_at':time.time(),'clean':CLEAN}
            s.pos[s.book_key()]=state;s.pos['_last']=s.book.path
        atomic_text(POS_FILE,json.dumps(s.pos,ensure_ascii=False));return False
    def save(s):
        if s.save_timer is not None:GLib.source_remove(s.save_timer);s.save_timer=None
        return s.flush_position()
    def restore_position_view(s):
        """The initial render happens before the window is allocated; scroll again once it is on screen."""
        if not s.book:return False
        s.show()
        if s.cfg['mode']=='pacer' and not s.cfg['beginner'] and s.pacer.a<=s.i<s.pacer.b:
            s.pacer.buf.move_mark(s.pacer.follow,s.pacer.span(s.i)[1]);s.pacer.scroll_to_mark(s.pacer.follow,0,True,0,.35)
        return False
    def chunk_len(s,i):  # never merge across a sentence end or paragraph break
        b=s.book
        for k in range(i,min(i+s.cfg['chunk'],b.n)):
            if k>i and b.is_para_start(k):return k-i
            if END_RE.search(b.words[k]):return k-i+1
        return min(s.cfg['chunk'],b.n-i)

    # ---- bookmarks
    def current_bookmarks(s):return s.bookmarks.setdefault(s.book_key(),[]) if s.book else []
    def is_bookmarked(s):return bool(s.book and any(x.get('i')==s.i for x in s.current_bookmarks()))
    def write_bookmarks(s):atomic_text(BOOKMARKS,json.dumps(s.bookmarks,indent=1,ensure_ascii=False))
    def toggle_bookmark(s):
        if not s.book:return
        marks=s.current_bookmarks();hit=next((x for x in marks if x.get('i')==s.i),None)
        if hit:marks.remove(hit);msg=s.t('bookmark_removed')
        else:
            marks.append({'i':s.i,'chapter':s.book.chapter(s.i),'text':s.book.sentence(s.i)[:180],'created':int(time.time())});marks.sort(key=lambda x:x['i']);msg=s.t('bookmark_added')
        s.write_bookmarks();s.bookmarkbtn.set_icon_name('starred-symbolic' if s.is_bookmarked() else 'non-starred-symbolic');s.status(msg)
    def bookmarks_dialog(s):
        if not s.book:return
        d=Adw.Dialog(title=s.t('bookmarks_title'),content_width=560,content_height=520,follows_content_size=False)
        hb=Adw.HeaderBar();add=Gtk.Button(label=s.t('add_bookmark'),css_classes=['suggested-action']);hb.pack_start(add)
        box=Gtk.Box(orientation=Gtk.Orientation.VERTICAL,spacing=12,margin_top=12,margin_bottom=18,margin_start=18,margin_end=18);lb=Gtk.ListBox(css_classes=['boxed-list'],selection_mode=Gtk.SelectionMode.NONE);empty=Gtk.Label(css_classes=['dim-label'],margin_top=40)
        if s.book:
            lang=Gtk.Entry(text=s.book.lang,placeholder_text=s.t('language_code'))
            langrow=Adw.ActionRow(title=s.t('book_language'));langrow.add_suffix(lang);box.append(langrow)
            def set_language(*_):
                code=lang_code(lang.get_text())
                if lang.get_text().strip() and not code:return s.status(s.t('language_code'))
                s.book.lang=code;s.book.lemmas=[lemma_of(w,code) for w in s.book.words];s.book.genders=gender.genders(s.book.words,gender_data(),s.book.para_start) if code=='de' else None
                s.pacer.set_direction(Gtk.TextDirection.RTL if rtl(code) else Gtk.TextDirection.LTR);s.page.set_direction(s.pacer.get_direction());s.setup_gloss();s.page.b=0;s.show();s.save()
            lang.connect('activate',set_language)
        box.append(lb);box.append(empty);view=Adw.ToolbarView(content=box);view.add_top_bar(hb);d.set_child(view)
        def refresh(*_):
            lb.remove_all();marks=s.current_bookmarks();empty.set_label(s.t('no_bookmarks'));empty.set_visible(not marks)
            for mark in marks:
                title=mark.get('chapter') or f'{mark["i"]+1:,} / {s.book.n:,}';row=Adw.ActionRow(title=title,subtitle=mark.get('text',''),activatable=True)
                go=lambda _row,m=mark:(d.close(),s.goto(m['i']))
                row.connect('activated',go);remove=Gtk.Button(icon_name='edit-delete-symbolic',tooltip_text=s.t('remove_bookmark'),valign=Gtk.Align.CENTER)
                def drop(*_,m=mark):s.current_bookmarks().remove(m);s.write_bookmarks();s.bookmarkbtn.set_icon_name('starred-symbolic' if s.is_bookmarked() else 'non-starred-symbolic');refresh()
                remove.connect('clicked',drop);row.add_suffix(remove);lb.append(row)
        def add_here(*_):
            if not s.is_bookmarked():s.toggle_bookmark()
            refresh()
        add.connect('clicked',add_here);refresh();d.present(s)

    # ---- display
    def show(s):
        if not s.book:return
        b,c,i=s.book,s.cfg,s.i;n=s.chunk_len(i);cw=c['context_words']
        if c['mode']=='rsvp':s.cv.queue_draw();s.ctx.render(max(0,i-cw),min(b.n,i+cw));s.ctx.highlight(i,n,c['dim_read'])
        elif c['beginner']:
            p=s.page
            if not(p.a<=i and i+n<=p.b):a=b.para_of(i);k=bisect.bisect_right(b.para_start,a+c['page_words']);p.render(a,min(b.n,b.para_start[k] if k<len(b.para_start) else b.n))
            p.highlight(i,n,c['dim_read'])
        else:s.pacer.b or s.pacer.render(0,b.n);s.pacer.highlight(i,n,c['dim_read'])
        s.prog.set_title(b.chapter(i) or b.name);k=bisect.bisect_right(b.chapter_idx,i)-1;k>=0 and s.chapters.select_row(s.chapters.get_row_at_index(k));s.prog.set_subtitle(f'{i+1:,} / {b.n:,}   ·   {s.t("minutes_left",minutes=(b.n-i)//c["wpm"])}');s.pbar.set_fraction(i/b.n)
        s.bookmarkbtn.set_icon_name('starred-symbolic' if s.is_bookmarked() else 'non-starred-symbolic');s.save_later()
    def draw_word(s,area,cr,W,H):
        if not s.book:return
        c=s.cfg;chunk=s.book.words[s.i:s.i+s.chunk_len(s.i)];w=' '.join(chunk);mid=len(chunk)//2
        p=sum(len(x)+1 for x in chunk[:mid])+min((len(chunk[mid])-1)//3,4)
        fd=Pango.FontDescription(f'{c["font_word"]} {c["word_size"]}px');lay=lambda t:(l:=area.create_pango_layout(t),l.set_font_description(fd),l)[-1]
        if rtl(s.book.lang) or any(unicodedata.category(ch).startswith('M') for ch in w):
            full=lay(w);fw,fh=full.get_pixel_size();cr.set_source_rgb(*[int(c['fg'][i:i+2],16)/255 for i in (1,3,5)]);cr.move_to((W-fw)/2,(H-fh)/2);PangoCairo.show_layout(cr,full);return
        L,P,R=lay(w[:p]),lay(w[p]),lay(w[p+1:]);pw,ph=P.get_pixel_size();cx,cy=W/2,H/2
        rgb=lambda h:cr.set_source_rgb(*[int(h[i:i+2],16)/255 for i in(1,3,5)])
        if c['pivot_guides']:
            rgb(c['dim']);cr.set_line_width(2)
            for y in(cy-ph*.75,cy+ph*.75):cr.move_to(cx,y-ph*.12);cr.line_to(cx,y+ph*.12)
            cr.stroke()
        gs=s.genders();g=gs and len(chunk)==1 and gs[s.i];fg=c[{'m':'masculine','f':'feminine','n':'neuter'}[g]] if g else c['fg']
        for lay_,x,col in((L,cx-pw/2-L.get_pixel_size()[0],fg),(P,cx-pw/2,c['pivot']),(R,cx+pw/2,fg)):
            rgb(col);cr.move_to(x,cy-ph/2);PangoCairo.show_layout(cr,lay_)
        if s.gloss and (gl:=' · '.join(g for g in (s.gloss.get(x,c['gloss_threshold']) for x in chunk) if g)):
            G=area.create_pango_layout(gl);G.set_font_description(Pango.FontDescription(f'{c["font_text"]} {c["word_size"]//3}px'));gw,gh=G.get_pixel_size();rgb(c['gloss']);cr.move_to(cx-gw/2,cy+ph*1.1);PangoCairo.show_layout(cr,G)

    # ---- playback
    def tick(s):
        s.show();b,c=s.book,s.cfg;n=s.chunk_len(s.i);last=b.words[s.i+n-1];d=60000/c['wpm']*n
        if END_RE.search(last):d*=c['sentence_pause']
        elif COMMA_RE.search(last):d*=c['comma_pause']
        if any(len(w)>=c['long_word_len'] for w in b.words[s.i:s.i+n]):d*=c['long_word_pause']
        if any(s.is_unknown(l) for l in b.lemmas[s.i:s.i+n]):d*=c['unknown_pause']
        if s.i+n<b.n and b.is_para_start(s.i+n):d=max(d,60000/c['wpm']*c['paragraph_pause'])
        s.timer=GLib.timeout_add(int(d),s.step)
    def step(s):
        s.timer=None;n=s.chunk_len(s.i)
        s.session_words(n)
        s.i+=n
        if s.i<s.book.n:s.tick()
        else:s.i=s.book.n-1;s.stop()
        return False
    def play(s):
        s.resume=False
        if not s.book or s.playing:return
        s.playing=True;s.token+=1;s.playbtn.set_icon_name('media-playback-pause-symbolic')
        s.session=s.session or {'at':time.monotonic(),'words':0}       # a reading session, for the anonymous totals
        if s.cfg['hide_bars_when_playing']:s.tv.set_reveal_top_bars(False)
        s.ra_sentence() if s.ra else s.tick()
    def stop(s):
        if s.timer:GLib.source_remove(s.timer);s.timer=None
        s.playing=False;s.token+=1;s.tts.stop_audio();s.playbtn.set_icon_name('media-playback-start-symbolic');s.tv.set_reveal_top_bars(True);s.save()
        s.session_end()
    def closing(s):
        """Window closing: the run in progress is a finished session, and its event needs a moment to leave."""
        s.save();s.session_end()
        s.ph and s.ph.close()
    def session_words(s,n):
        if s.session:s.session['words']+=n     # every path that advances the reader has to count, or the session is dropped
    def session_end(s):
        """A finished reading session, as two ranges. Never what was read: no title, no words."""
        x=s.session;s.session=None
        if not x:return
        seconds=time.monotonic()-x['at']
        if seconds<20 or x['words']<50:return               # a tap or a page turn is not a session
        minutes=seconds/60
        wpm=s.cfg['wpm']
        wb='under_150' if wpm<150 else '150_249' if wpm<250 else '250_399' if wpm<400 else '400_599' if wpm<600 else '600_plus'
        mb='under_5' if minutes<5 else '5_14' if minutes<15 else '15_29' if minutes<30 else '30_59' if minutes<60 else '60_plus'
        if s.ph:
            s.ph.track('reading_session_completed',wpm_bucket=wb,minutes_bucket=mb,mode=s.cfg['mode'])
            s.ph.first_value(wpm_bucket=wb)
    # read-along: piper reads each sentence, the highlight follows the audio, WPM sets the speech speed
    def set_ra(s,on):
        if s.ra==on:return
        s.ra=on;s.save_later()
        if s.playing:s.stop();s.play()
    def ra_scale(s,name):return max(0.5,min(2.0,s.tts.natural_rate(name,s.status)*60/s.cfg['wpm']))*s.cfg['tts_speed']
    def ra_sentence(s):
        b=s.book;a=s.i;e=b.sent_end(a);name=merged(s.cfg,'tts_voices').get(b.lang)  # starts exactly where you are, to the end of the sentence
        if not name:s.status(f'no voice for "{b.lang}", falling back to the pacer');s.rabtn.set_active(False);return
        tok=s.token;text=' '.join(b.words[a:e])
        def go():
            try:wav,secs=s.tts.synth(text,name,s.status,s.ra_scale(name))
            except Exception as ex:return s.status(f'speech failed: {ex}')
            GLib.idle_add(s.ra_play,tok,a,e,wav,secs)
            if e<b.n:  # prefetch the next sentence while this one plays
                try:s.tts.synth(' '.join(b.words[e:b.sent_end(e)]),name,s.status,s.ra_scale(name))
                except Exception:pass
        threading.Thread(target=go,daemon=True).start()
    def ra_play(s,tok,a,e,wav,secs):
        if tok!=s.token or not s.playing:return False
        try:s.tts.play(wav)
        except Exception as ex:s.status(str(ex));s.stop();return False
        ws=s.book.words[a:e];tot=sum(len(w)+1 for w in ws);s.ra_d=[secs*1000*(len(w)+1)/tot for w in ws];s.ra_a,s.ra_e=a,e;s.i=a;s.ra_tick();return False
    def ra_tick(s):
        s.show();s.timer=GLib.timeout_add(int(s.ra_d[s.i-s.ra_a]),s.ra_step)
    def ra_step(s):
        s.timer=None;s.i+=1;s.session_words(1)   # read-along advances one word at a time, not through step()
        if s.i<s.ra_e:s.ra_tick()
        elif s.i<s.book.n:s.ra_sentence()
        else:s.i=s.book.n-1;s.stop()
        return False
    def toggle(s):s.stop() if s.playing else s.play()
    def goto(s,i,keep_playing=False):
        if not s.book or i is None:return
        was=s.playing;s.stop();s.i=max(0,min(s.book.n-1,i));s.show();keep_playing and was and s.play()
    def jump(s,d):s.book and s.goto(s.i+d,keep_playing=True)
    def replay(s):s.book and s.goto(s.book.sent_start(s.i),keep_playing=True)

    # ---- unknown words
    def is_unknown(s,lemma):return bool(s.book and f'{s.book.lang}:{lemma}' in s.unknown)
    def toggle_unknown(s,i):
        if s.book and i is not None and s.book.lemmas[i]:s.set_unknown(s.book.lemmas[i],not s.is_unknown(s.book.lemmas[i]))
    def set_unknown(s,lemma,flag):
        if not s.book or not lemma or s.is_unknown(lemma)==flag:return
        key=f'{s.book.lang}:{lemma}'
        (s.unknown.add if flag else s.unknown.discard)(key);UNKNOWN.write_text('\n'.join(sorted(s.unknown))+'\n')
        for t in(s.pacer,s.ctx,s.page):t.b and t.mark_unknown(only=lemma)
        s.status(s.t('unknown_words',count=len(s.unknown)))

    def learn(s,i):s.gloss and s.set_learned(s.gloss.raw(s.book.words[i])[1],True)
    def set_learned(s,lemma,flag):
        if not s.gloss or (lemma in s.gloss.learned)==flag:return
        s.gloss.learn(lemma,flag);s.page.refresh_gloss();s.cfg['mode']=='rsvp' and s.cv.queue_draw();s.status(s.t('words_learned',count=len(s.gloss.learned)))

    # ---- dictionary / speech
    def lookup(s,i):
        if not s.book or i is None:return
        was=s.playing;s.goto(i);s.resume=was  # flow resumes from here when the popup closes
        b=s.book;w=strip(b.words[i]);lemma=lemma_of(w,b.lang)
        if not w:return
        pk=s.pack();s.lex_senses=pk.senses(w) if pk else []
        s.word,s.lemma=w,lemma;s.req+=1;s.show_def(w,lemma,[('','…')]);s.unkbtn.set_active(s.is_unknown(lemma))
        s.learnbtn.set_visible(bool(s.gloss));s.gloss and s.learnbtn.set_active(s.gloss.raw(w)[1] in s.gloss.learned);s.pop.present(s)
        threading.Thread(target=s.fetch,args=(s.req,w,lemma,b.lang,b.sentence(i),b.name),daemon=True).start()
    def pack(s):
        """The offline dictionary for book language -> native language, beginner mode or not. None when there is no pair."""
        if s.gloss:return s.gloss
        pair=(s.book.lang,s.cfg['native_lang'])
        if pair[0]==pair[1]:return None
        if not(s.lex and (s.lex.src,s.lex.tgt)==pair):s.lex=Gloss(*pair,s.status,lambda:False)   # downloads once if missing
        return s.lex
    def fetch(s,req,w,lemma,lang,sent,bookname):
        pending=[('','…')]
        emit=lambda out:req==s.req and GLib.idle_add(s.show_def,w,lemma,out+pending,req)
        try:out,gloss=s.dict.lookup(w,lemma,lang,[x.strip() for x in s.cfg['dict_langs'].split(',') if x.strip()],emit)
        except Exception as e:out,gloss=[(s.t('lookup_failed'),str(e))],''
        if req!=s.req:return
        offline=s.lex_senses
        GLib.idle_add(s.show_def,w,lemma,out or ([] if offline else [(s.t('not_found'),s.t('no_entry'))]),req)
        gloss=gloss or '; '.join(m for _,m in offline)[:300]   # no web entry: the offline meaning still makes an Anki card
        gloss and s.add_vocab(w,lemma,gloss,sent,bookname)
    def show_def(s,w,lemma,entries,req=None):
        if req is not None and req!=s.req:return False   # a slow answer for a word you already moved past
        s.pop_title.set_title(w);s.pop_title.set_subtitle(f'→ {lemma}' if lemma!=w.lower() else '');b=s.defn.get_buffer();b.set_text('')
        if s.lex_senses:
            b.insert_with_tags(b.get_end_iter(),f'{s.cfg["native_lang"]}  ·  offline\n',s.tag_src)
            b.insert(b.get_end_iter(),'\n'.join(f'{pos}: {m}' if pos else m for pos,m in s.lex_senses)+'\n\n')
        for src,t in entries:src and b.insert_with_tags(b.get_end_iter(),src+'\n',s.tag_src);b.insert(b.get_end_iter(),t+'\n\n')
        return False
    def web_url(s):
        t=merged(s.cfg,'web_dicts');lang=s.book.lang;url=t.get(lang) or t.get('*') or 'https://{lang}.wiktionary.org/wiki/{word}';w=s.lemma or s.word
        if 'duden' in url:w=w.translate(str.maketrans({'ä':'ae','ö':'oe','ü':'ue','Ä':'Ae','Ö':'Oe','Ü':'Ue','ß':'sz'}))
        return url.format(word=urllib.parse.quote(w),lang=lang)
    def webdict(s):Gtk.UriLauncher(uri=s.web_url()).launch(s,None,None)
    def say(s,text):
        if not s.book or not text:return
        name=merged(s.cfg,'tts_voices').get(s.book.lang)
        if not name:return s.status(f'no voice configured for "{s.book.lang}" (settings → tts voices)')
        s.tts.say(text,name,s.status)
    def speaking(s):p=s.tts.proc;return bool(p) and p.poll() is None
    def speak(s):  # P: read from the current word to the end of the sentence; press again to stop
        if s.speaking():return s.tts.stop_audio()
        s.book and s.say(' '.join(s.book.words[s.i:s.book.sent_end(s.i)]))
    def add_vocab(s,w,lemma,gloss,sent,bookname):
        if not s.cfg['save_vocab'] or lemma in s.seen:return
        if not VOCAB.exists():VOCAB.write_text('#separator:tab\n#html:false\n#tags:speedready\n#columns:Word\tLemma\tMeaning\tSentence\tBook\n')
        s.seen.add(lemma)
        with VOCAB.open('a') as f:f.write('\t'.join(x.replace('\t',' ').replace('\n',' ') for x in(w,lemma,gloss,sent,bookname))+'\n')

    # ---- settings
    def settings(s):
        d=Adw.PreferencesDialog(title=s.t('settings_title'));page=Adw.PreferencesPage();d.add(page)
        d.connect('closed',lambda *_:setattr(s,'beginner_row',None))  # stop refreshing a row that is gone
        groups={s.t('reading'):('mode','wpm','chunk','follow_margin','dim_read','hide_bars_when_playing','pivot_guides','page_words','context_words'),
                s.t('pauses'):('sentence_pause','comma_pause','paragraph_pause','long_word_len','long_word_pause','unknown_pause'),
                s.t('look'):('font_text','text_size','font_word','word_size','bg','fg','dim','pivot','highlight','panel','accent','unknown'),
                s.t('dictionary_speech'):('dict_langs','web_dicts','translate_provider','tts_voices','txt_lang','save_vocab'),
                s.t('beginner_mode'):('beginner','native_lang','ui_lang','gloss_threshold','gloss'),
                'Deutsch':('noun_gender','masculine','feminine','neuter'),
                s.t('privacy'):('analytics',)}
        def upd(k,v):
            s.cfg[k]=v
            if k=='analytics' and not v and s.ph:s.ph.opt_out()   # first: the anonymous id goes even when the settings file cannot be written
            s.write_cfg();k in BOOK_PREFS and s.save_later();k in('beginner','native_lang') and s.setup_gloss();k=='ui_lang' and s.refresh_ui_text();s.apply()
        for gname,keys in groups.items():
            g=Adw.PreferencesGroup(title=gname);page.add(g)
            for k in keys:
                v=s.cfg[k];title=s.t(k) if k in TEXT['en'] else k.replace('_',' ')
                if k=='mode':
                    r=Adw.ComboRow(title=title,model=Gtk.StringList.new(['pacer','rsvp']));r.set_selected(0 if v=='pacer' else 1)
                    r.connect('notify::selected',lambda r,_:upd('mode',['pacer','rsvp'][r.get_selected()]))
                elif k in('native_lang','ui_lang'):
                    opts=LANGUAGES if k=='native_lang' else (('pt','Português (Brasil)'),('en','English'))
                    r=Adw.ComboRow(title=title,model=Gtk.StringList.new([name for code,name in opts]));r.set_selected(next((i for i,(code,_) in enumerate(opts) if code==v),0))
                    r.connect('notify::selected',lambda r,_,k=k,opts=opts:upd(k,opts[r.get_selected()][0]))
                elif k=='translate_provider':
                    opts=('deepl','google');r=Adw.ComboRow(title=title,model=Gtk.StringList.new(['DeepL','Google']));r.set_selected(opts.index(v) if v in opts else 0)
                    r.connect('notify::selected',lambda r,_:upd('translate_provider',opts[r.get_selected()]))
                elif isinstance(v,bool):
                    r=Adw.SwitchRow(title=title,active=v);r.connect('notify::active',lambda r,_,k=k:upd(k,r.get_active()))
                    if k=='beginner':s.beginner_row=r;s.update_banner()  # the switch can't say "on, but no dictionary"; its subtitle can
                elif isinstance(v,(int,float)):
                    lo,hi,st=RANGES.get(k,(0.5,10,0.1));r=Adw.SpinRow.new_with_range(lo,hi,st);r.set_title(title);r.set_digits(0 if isinstance(v,int) else 2 if st<0.1 else 1);r.set_value(v)
                    r.connect('notify::value',lambda r,_,k=k,t=type(v):upd(k,t(r.get_value())))
                elif v.startswith('#'):
                    r=Adw.ActionRow(title=title);cb=Gtk.ColorDialogButton(dialog=Gtk.ColorDialog(with_alpha=False),valign=Gtk.Align.CENTER);rgba=Gdk.RGBA();rgba.parse(v);cb.set_rgba(rgba)
                    cb.connect('notify::rgba',lambda cb,_,k=k:upd(k,'#%02x%02x%02x'%tuple(int(x*255) for x in(cb.get_rgba().red,cb.get_rgba().green,cb.get_rgba().blue))));r.add_suffix(cb)
                else:
                    r=Adw.EntryRow(title=title,text=v);r.connect('apply',lambda r,k=k:upd(k,r.get_text()));r.set_show_apply_button(True)
                g.add(r)
        g=Adw.PreferencesGroup(description=f'vocab: {VOCAB}\nunknown words: {UNKNOWN} ({len(s.unknown)})\nlemmatizer: {"on" if simplemma else "off (pip install simplemma)"}');page.add(g)
        d.present(s)

class App(Adw.Application):
    def __init__(s):super().__init__(application_id=APP_ID);s.connect('activate',lambda app:Win(app,sys.argv[1] if len(sys.argv)>1 else None).present())

if __name__=='__main__':App().run(None)
