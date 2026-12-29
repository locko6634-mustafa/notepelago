// Turkish strings, keyed by the English source text.
export const map = {
  // dates and tasks
  'date unknown': 'tarihi belirsiz',
  today: 'bugün',
  yesterday: 'dün',
  '{n} days ago': '{n} gün önce',
  '{n} months ago': '{n} ay önce',
  'over a year ago': 'bir yıldan eski',
  'no due date': 'tarihsiz',
  '{n} days late': '{n} gün gecikti',
  'due yesterday': 'dün bitmeliydi',
  'due today': 'bugün',
  'due tomorrow': 'yarın',
  'due in {n} days': '{n} gün sonra',
  'on the shelf': 'rafta',
  'Untitled note': 'Başlıksız not',
  'Loose notes': 'Genel notlar',

  // labels on the map
  '{n} notes, {ago}': '{n} not, {ago}',
  '{n} tasks late': '{n} iş gecikti',
  '{n} tasks, first {when}': '{n} iş, ilki {when}',
  '1 task, {when}': '1 iş, {when}',
  '{title}, {when}': '{title}, {when}',

  // map and cover
  'Map of your notes. Topics are islands, notes are houses. Arrow keys turn the map, with Shift they move it, plus and minus zoom. The Topics button lists the same notes.':
    'Notların haritası. Konular ada, notlar ev. Ok tuşları çevirir, Shift ile kaydırır, artı ve eksi yaklaştırıp uzaklaştırır. Aynı notlar Konular düğmesinde liste olarak durur.',
  'Building the islands': 'Adalar kuruluyor',
  'Reading your notes': 'Notların okunuyor',
  'No notes yet': 'Henüz not yok',
  'Open the notes workspace': 'Not çalışma alanını aç',
  'The map could not be read': 'Notların haritası okunamadı',
  'The map data is missing or damaged ({reason}). Your notes are not affected.':
    'Harita verisi henüz hazırlanmamış ya da bozuk ({reason}). Notlarına bir şey olmadı.',
  'Try again': 'Yeniden dene',
  'The map could not be drawn on this device. Your notes are listed here, and you can still search, read and edit them.':
    'Harita bu cihazda çizilemedi. Notların burada; arama, okuma ve düzenleme çalışır.',
  'The notes workspace could not be opened. Try restarting the app.':
    'Not çalışma alanı açılamadı. Uygulamayı yeniden başlatmayı dene.',
  'This is a record. It has no house on the map; you can find it in the harbour log.':
    'Bu bir kayıt; haritada evi yok, Liman defterinde durur.',
  'This note is not on the map yet. It will appear shortly.': 'Bu not henüz haritada değil, birazdan görünür.',
  'The open note has been deleted.': 'Açık not silinmiş.',

  // top bar and search
  'Search notes': 'Notlarda ara',
  'Search results': 'Arama sonuçları',
  Topics: 'Konular',
  'All islands': 'Bütün adalar',
  'New note': 'Yeni not',
  'Harbour log': 'Liman defteri',
  Settings: 'Ayarlar',
  '{topic}, section: {heading}': '{topic}, bölüm: {heading}',
  '{topic}, {ago}': '{topic}, {ago}',
  '{n} results in the records': 'Kayıtlarda {n} sonuç',
  'Open in the harbour log': 'Liman defterinde aç',
  'No matching notes. Try a shorter word or look in Topics.': 'Eşleşen not yok; daha kısa bir sözcük dene ya da Konular listesine bak.',
  '{n} more notes. Add a word to narrow the search.': '{n} not daha var, aramayı daraltabilirsin.',
  'Notes: {notes}. Records: {records}.': '{notes} not, kayıtlarda {records} sonuç',
  'Notes: {notes}.': '{notes} not',

  // coming tasks
  'Coming up': 'Yaklaşan işler',
  '{n} more tasks': '{n} iş daha',
  'Show less': 'Kısalt',

  // reading panel
  Edit: 'Düzenle',
  Close: 'Kapat',
  'Reading the note': 'Okunuyor',
  'Last written {ago}': 'Son yazı {ago}',
  'Last written: date unknown': 'Son yazının tarihi belirsiz',
  'Task: {when}': 'Yapılacak iş, {when}',
  'Linked notes': 'Bağlı notlar',
  'History, {n} records': 'Geçmişi, {n} kayıt',
  'Show {n} more notes': '{n} not daha göster',
  'Show {n} more records': '{n} kayıt daha göster',
  'The file could not be read as text.': 'Dosya metin olarak okunamadı.',
  'This note is still empty. Press Edit to start writing.': 'Bu not henüz boş. Düzenle ile yazmaya başlayabilirsin.',
  'The full note could not be shown. {reason} A summary is below.': 'Notun tamamı gösterilemedi. {reason} Aşağıda özeti var.',
  'The full note could not be shown. {reason}': 'Notun tamamı gösterilemedi. {reason}',

  // topics
  '{n} notes, last written {ago}': '{n} not, son yazı {ago}',
  '{ago}. Task: {when}': '{ago}, işi {when}',
  'Go to island': 'Adaya git',
  'Go to island: {name}': 'Adaya git: {name}',

  // harbour log
  'Search the records': 'Kayıtlarda ara',
  'There are no records yet.': 'Henüz otomatik kayıt yok.',
  'No matching records. Try a shorter word.': 'Eşleşen kayıt yok; daha kısa bir sözcük dene.',
  '{n} results': '{n} sonuç',
  '{n} records, newest first': '{n} kayıt, yeniden eskiye',

  // new note
  Title: 'Başlık',
  Island: 'Hangi adada dursun',
  'Create and write': 'Oluştur ve yaz',
  'Enter a title.': 'Başlık yaz.',
  'This title cannot be used as a file name. Use at least one letter or number.':
    'Bu başlıktan dosya adı çıkmıyor; en az bir harf ya da rakam kullan.',
  'A note with this name already exists. Choose another title.': 'Bu adda bir not zaten var, başka bir başlık yaz.',
  'The note could not be created. {reason}': 'Not oluşturulamadı. {reason}',

  // settings
  Language: 'Dil',
  'Notes folder': 'Not klasörü',
  'Change folder': 'Klasörü değiştir',
  'The folder could not be changed.': 'Klasör değiştirilemedi.',
  'Low power': 'Düşük güç',
  'Draws the map with less detail and less often.': 'Harita daha az ayrıntıyla ve daha seyrek çizilir.',
  'Keep moving in the background': 'Arka planda da çalış',
  'Sea and boats move while the window is behind others.': 'Pencere arkadayken deniz ve tekneler hareket eder.',
  'Stop movement': 'Hareketi durdur',
  'Sea and boats stand still.': 'Deniz ve tekneler durur.',
  'Text size, saving and default folders are in the settings of the notes workspace.':
    'Yazı boyutu, kayıt ve klasör ayarları not çalışma alanının kendi ayarlarındadır.',
  'The setting could not be saved. {reason}': 'Ayar kaydedilemedi. {reason}',

  // help
  Help: 'Yardım',
  'What you see': 'Gördüklerin',
  'A topic. Every folder with notes becomes one; notes without a folder of their own share one island.': 'Bir konu. İçinde not olan her klasör bir ada olur; klasörü olmayan notlar tek adada toplanır.',
  House: 'Ev',
  'A note. It keeps its place. The more links a note has, the bigger its house.': 'Bir not. Yeri değişmez. Bağlantısı çok olan notun evi büyüktür.',
  'Light in the windows': 'Pencerede ışık',
  'Written recently.': 'Yakında yazılmış.',
  Fog: 'Sis',
  'Nobody has touched this topic for a long time.': 'Bu konuya uzun süredir dokunulmamış.',
  'Sailing boat': 'Yelkenli',
  'An open task with a date. It comes closer as the day approaches and turns red when it is late.': 'Tarihli açık iş. Günü geldikçe yaklaşır, gecikince kızarır.',
  'Dashed line on the water': 'Suda kesikli çizgi',
  'Topics whose notes link to each other.': 'Notları birbirine bağlı konular.',
  'On the map': 'Haritada',
  Search: 'Ara',
  'Edit the open note': 'Açık notu düzenle',
  'Turn the map': 'Haritayı çevir',
  'Move the map': 'Haritayı kaydır',
  'Zoom the map': 'Haritayı yaklaştır, uzaklaştır',
  'One step back': 'Bir adım geri',
  Everywhere: 'Her yerde',
  'Open a note by name': 'Adıyla not aç',
  'All commands': 'Bütün komutlar',
  'Larger, smaller and normal text': 'Yazıyı büyüt, küçült, normale al',
  'This help': 'Bu yardım',
  'While writing': 'Yazarken',
  'Switch between writing and reading': 'Yazma ve okuma arasında geç',
  'Search in all notes': 'Bütün notlarda ara',
  'Task box on or off': 'İş kutusunu aç, kapat',
  'Let Tab leave the text instead of indenting': 'Tab girinti yapmasın, metinden çıksın',
  'Back to the map': 'Haritaya dön',

  // tasks and search
  'Add task': 'İş ekle',
  'New task': 'Yeni iş',
  'What has to be done?': 'Ne yapılacak?',
  'Until when?': 'Ne zamana kadar?',
  'Write what has to be done.': 'Ne yapılacağını yaz.',
  'Choose a date. Tasks without a date do not get a boat.': 'Tarih seç. Tarihsiz işin teknesi olmaz.',
  'The task could not be added. {reason}': 'İş eklenemedi. {reason}',
  'The task could not be changed. {reason}': 'İş değiştirilemedi. {reason}',
  'It is written at the end of “{name}” as a line with a box and a date, and a boat sets sail on the map.': '“{name}” notunun sonuna kutulu ve tarihli bir satır olarak yazılır; haritada bir tekne yola çıkar.',
  'Added to “{name}”. The boat appears in a moment.': '“{name}” notuna eklendi. Tekne birazdan görünür.',
  '{topic}, in the text: {line}': '{topic}, metinde: {line}',
  'Searching the text of the notes': 'Notların metni aranıyor',
  'There is no .md file in this folder. Write your first note and the first island appears here. Every folder with notes becomes an island.':
    'Bu klasörde .md dosyası yok. İlk notunu yaz, ilk ada burada belirsin. İçinde not olan her klasör bir ada olur.',
  'Choose another folder': 'Başka klasör seç',
};
