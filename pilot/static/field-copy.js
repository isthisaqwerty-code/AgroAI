const fieldCopy = {
  fieldsTab:["Мои поля","Maydonlarim"], photoTab:["Проверка по фото","Surat tekshiruvi"],journal:["Журнал","Kundalik"],profile:["Профиль","Profil"],
  intro:["Выберите поле для осмотра или добавьте своё.","Maydonni tanlang yoki yangisini qo‘shing."],
  drawHelp:["Отметьте углы поля или пройдите по границе с телефоном. Края исключим автоматически.","Maydon burchaklarini belgilang yoki telefon bilan chegara bo‘ylab yuring. Chetlar avtomatik chiqariladi."],
  import:["Из файла","Fayldan"],walk:["Обойти с GPS","GPS bilan yurish"], walking:["Идёт запись GPS. Для сохранения замкните контур.","GPS yozilmoqda. Saqlash uchun konturni yoping."],
  locate:["Привязать место осмотра по GPS","Joyni GPS orqali belgilash"],outside:["Точка вне выбранного поля.","Nuqta tanlangan maydondan tashqarida."],gpsError:["GPS недоступен. Проверьте разрешение на геолокацию.","GPS ishlamadi. Joylashuv ruxsatini tekshiring."],gpsWeak:["Сигнал GPS слабый. Выйдите на открытое место.","GPS signali zaif. Ochiq joyga chiqing."],
  weather:["Погода на поле","Maydon ob-havosi"], forecast:["Прогноз на 24 часа","24 soatlik prognoz"],rain:["Осадки","Yog‘in"],wind:["Максимальный ветер","Eng yuqori shamol"],dew:["Точка росы","Shudring nuqtasi"],wet:["Возможна влага на листьях. Утром проверьте нижние листья.","Barglar namlanishi mumkin. Ertalab pastki barglarni tekshiring."], weatherFail:["Прогноз недоступен. Попробуйте позже.","Prognoz olinmadi. Keyinroq urinib ko‘ring."],
  ops:["Ожидается дождь или заметный ветер. Перед полевыми работами проверьте условия на месте.","Yomg‘ir yoki shamol kutilmoqda. Ish boshlashdan oldin sharoitni tekshiring."],
  ndvi:["Зелёный покров","Yashil qoplama"],ndmi:["Влажность кроны","Barg qoplami namligi"],
  empty:["Пригодного снимка пока нет. Возможны облака. Выберите больший период или проверьте лист по фото.","Yaroqli tasvir topilmadi. Bulut bo‘lishi mumkin. Davrni uzaytiring yoki barg suratini tekshiring."],
  noNotes:["Здесь появятся сохранённые осмотры выбранного поля.","Tanlangan maydonning saqlangan kuzatuvlari shu yerda chiqadi."],demoSaved:["Запись добавлена в деможурнал до закрытия страницы.","Qayd sahifa yopilguncha demo kundaligiga saqlandi."],
  tgProfile:["Вход через Telegram выполнен. Журнал хранится на этом устройстве.","Telegram orqali kirildi. Kundalik ushbu qurilmada saqlanadi."],
  inspectPlan:["Утром осмотрите соседние растения и обе стороны листа. Отметьте распространение в журнале. Пыль, ожог и нехватка питания могут выглядеть похоже. Перед обработкой подтвердите причину с агрономом.","Ertalab qo‘shni o‘simliklar va bargning ikki tomonini tekshiring. Tarqalishini kundalikka yozing. Chang, kuyish va oziqa tanqisligi o‘xshash ko‘rinishi mumkin. Ishlovdan oldin agronom bilan sababini tasdiqlang."],
  healthyPlan:["На фото модель не распознала признаки изученных болезней. Если симптомы сохраняются, осмотрите соседние листья и сохраните наблюдение.","Model o‘rganilgan kasallik belgilarini aniqlamadi. Alomatlar qolsa, qo‘shni barglarni ko‘ring va kuzatuvni yozing."],
  recordOnly:["Для этой культуры доступен полевой журнал. Запишите симптомы и место осмотра.","Bu ekin uchun maydon kundaligi mavjud. Alomatlar va joyni qayd eting."],
  cherry:["Вишня / черешня","Gilos / olcha"],peach:["Персик","Shaftoli"],cotton:["Хлопок","G‘o‘za"],wheat:["Пшеница","Bug‘doy"],onion:["Лук","Piyoz"],melon:["Бахчевые","Poliz ekinlari"],
  limitations:["Карта показывает открытый грунт. Под крышей теплицы проверяйте листья по фото. На узких участках может не хватить чистых пикселей.","Xarita ochiq maydon uchun. Issiqxonada barg suratini tekshiring. Tor maydonda yaroqli piksellar yetishmasligi mumkin."]
};
for (const [key,values] of Object.entries(fieldCopy)) {
  localization.ru[key]=values[0]; localization.uz[key]=values[1];
}
const symptomLabels = [
  [/healthy/i,"Внешне здоровый лист","Sog‘lom ko‘rinadigan barg"],
  [/scab/i,"Парша","Kalmaraz"],[/black rot/i,"Чёрная гниль","Qora chirish"],
  [/rust/i,"Ржавчина","Zang"],[/powdery mildew/i,"Мучнистая роса","Unshudring"],
  [/bacterial spot/i,"Бактериальная пятнистость","Bakterial dog‘lanish"],[/late blight/i,"Фитофтороз","Fitoftoroz"],
  [/early blight/i,"Альтернариоз","Alternarioz"],[/mites/i,"Паутинный клещ","O‘rgimchakkana"],
  [/mosaic/i,"Мозаика","Mozaika"],[/curl virus/i,"Вирус скручивания листьев","Barg buralishi virusi"],
  [/leaf mold/i,"Листовая плесень","Barg mog‘ori"],[/septoria/i,"Септориоз","Septorioz"],
  [/target spot/i,"Мишеневидная пятнистость","Nishonsimon dog‘lanish"],[/scorch/i,"Ожог листьев","Barg kuyishi"],
  [/esca/i,"Эска","Eska"],[/isariopsis/i,"Пятнистость листьев","Barg dog‘lanishi"]
];
function symptomName(label) {
  const row = symptomLabels.find(([pattern])=>pattern.test(label));
  return row ? row[language==="uz"?2:1] : label;
}
Object.assign(localization.ru,{tabPhotoShort:"Фото",mapOptions:"Действия",reportTab:"Состояние поля и прогноз",saveVisit:"Записать осмотр в журнал"});
Object.assign(localization.uz,{tabPhotoShort:"Surat",mapOptions:"Amallar",reportTab:"Maydon holati va prognoz",saveVisit:"Kuzatuvni kundalikka yozish"});
Object.assign(localization.ru,{sceneDate:"Дата наблюдения",reconnect:"Повторить",networkDown:"Нет связи с сервером. Проверьте интернет.",invalidReply:"Сервер прислал неполный ответ. Повторите запрос.",slowServer:"Сервер долго отвечает. Попробуйте ещё раз."});
Object.assign(localization.uz,{sceneDate:"Kuzatuv sanasi",reconnect:"Qayta urinish",networkDown:"Server bilan aloqa yo‘q. Internetni tekshiring.",invalidReply:"Server javobi to‘liq emas. Qayta urinib ko‘ring.",slowServer:"Server javobi kechikdi. Qayta urinib ko‘ring."});
const monitoringCopy={
  ha:["га","ga"],mm:["мм","mm"],pixelZone:["Зона измерения","O‘lchov hududi"],inspectZone:["Рекомендуется осмотр","Ko‘rik tavsiya etiladi"],
  crossing:["Контур пересекает себя или повторяет отрезок. Отметьте другую точку.","Chegara o‘zini kesmoqda yoki kesma takrorlangan. Boshqa nuqtani tanlang."],
  clearCoverage:["Минимальная доля поля с пригодными пикселями","Maydondagi yaroqli piksellarning eng kam ulushi"],
  airTemp:["Средняя температура","O‘rtacha harorat"],weatherLoading:["Загружаем суточный архив Open-Meteo…","Open-Meteo kunlik arxivi yuklanmoqda…"],
  sourceLimit:["Исходное фото должно быть меньше 32 МБ.","Asl surat 32 MB dan kichik bo‘lishi kerak."],model_loading:["Модель загружается. Попробуйте чуть позже.","Model yuklanmoqda. Birozdan keyin urinib ko‘ring."],
  modelRetry:["Модель загружается. Повторная попытка","Model yuklanmoqda. Qayta urinish"],confidence:["Уверенность модели","Model ishonch darajasi"],
  localSaved:["Сохранено на устройстве · ожидает синхронизации","Qurilmada saqlandi · sinxronlash kutilmoqda"],cloudSaved:["Синхронизировано","Sinxronlangan"],
  guestChoice:["Включить поля и записи, созданные без входа на этом устройстве","Bu qurilmada hisobga kirmasdan kiritilgan maydon va qaydlarni qo‘shish"],
  invalid_crop:["Выберите поддерживаемую культуру.","Qo‘llab-quvvatlanadigan ekinni tanlang."],invalid_part:["Выберите часть растения.","O‘simlik qismini tanlang."],
  zoomIn:["Увеличить карту","Xaritani kattalashtirish"],zoomOut:["Уменьшить карту","Xaritani kichraytirish"]
};
for(const [key,[ru,uz]] of Object.entries(monitoringCopy)){
  localization.ru[key]=ru;localization.uz[key]=uz;
}
Object.assign(localization.ru,{example_unavailable:"Не удалось загрузить пример. Попробуйте снова.",guestChoice:"Включить местный журнал, созданный до входа в облачный аккаунт"});
Object.assign(localization.uz,{example_unavailable:"Namuna yuklanmadi. Qayta urinib ko‘ring.",guestChoice:"Bulut hisobiga kirishdan oldin yozilgan mahalliy kundalikni qo‘shish"});
for(const [key,ru,uz] of [
  ["analysisTiles","Тайлы анализа","Tahlil kataklari"],["tileEdge","Сторона тайла","Katak tomoni"],
  ["tileAuto","Автоматически","Avtomatik"],["tilesLoading","Рассчитываем сетку…","Kataklar hisoblanmoqda…"],
  ["tilesSelected","Выбрано тайлов","Tanlangan kataklar"],["tileScope","Область анализа","Tahlil hududi"],
  ["allTiles","Все тайлы","Barcha kataklar"],["chooseTiles","Выбрать на карте","Xaritadan tanlash"],
  ["tileInspect","Тайл для просмотра","Ko‘riladigan katak"],["tileAdd","Включить этот тайл","Katakni qo‘shish"],
  ["tileRemove","Исключить этот тайл","Katakni chiqarish"],["scanTiles","Проверить выбранные тайлы","Tanlangan kataklarni tekshirish"],
  ["tileExport","Скачать данные по тайлам (CSV)","Kataklar ma’lumotini yuklash (CSV)"],
  ["tilesObserved","С измерениями","O‘lchov mavjud"],
  ["tilePartial","Есть измерения по отдельным тайлам. Откройте их на карте.","Ayrim kataklar bo‘yicha o‘lchovlar bor. Ularni xaritada oching."],
  ["tileNoData","Недостаточно пригодных пикселей","Yaroqli piksellar yetarli emas"],
  ["tile_size","Выберите более крупный тайл для этого поля.","Bu maydon uchun kattaroq katak tanlang."],
  ["tile_selection","Выберите хотя бы один тайл из текущей сетки.","Joriy to‘rdan kamida bitta katak tanlang."]
]){localization.ru[key]=ru;localization.uz[key]=uz;}

for(const [key,ru,uz] of [["detectionImage","Обнаруженные участки на фото","Suratda aniqlangan hududlar"],["technology","О модели","Model haqida"],["sensorTitle","Прогноз по датчику","Sensor bo‘yicha prognoz"],["sensorHelp","CSV до 2 МБ: Time и Soil_Moisture или Humidity. Нужны минимум 48 часовых измерений. Время — с часовым поясом, например 2026-11-29T10:00:00+05:00.","2 MB gacha CSV: Time va Soil_Moisture yoki Humidity. Kamida 48 soatlik o‘lchov kerak. Vaqt mintaqasini kiriting, masalan 2026-11-29T10:00:00+05:00."],["sensorTarget","Показатель","Ko‘rsatkich"],["sensorSoil","Влажность почвы","Tuproq namligi"],["sensorHumidity","Влажность воздуха","Havo namligi"],["sensorUnits","Единицы датчика","Sensor birliklari"],["sensorUnit_raw","Показания датчика · условные единицы","Sensor ko‘rsatkichi · shartli birliklar"],["sensorUnit_percent","Проценты · 0–100","Foiz · 0–100"],["sensorUnit_fraction","Доля · 0–1","Ulush · 0–1"],["sensorRun","Рассчитать следующие 6 часов","Keyingi 6 soatni hisoblash"],["sensorLoading","Загружаем модель и считаем прогноз… Первый запуск может занять до 3 минут.","Model yuklanib, prognoz hisoblanmoqda… Birinchi ishga tushirish 3 daqiqagacha davom etishi mumkin."],["sensorOld","Исторический прогноз от","Tarixiy prognoz sanasi"],["sensorCurrent","Последнее измерение","Oxirgi o‘lchov"],["sensorTime","Время","Vaqt"],["sensorMedian","Ожидаемое значение","Kutilgan qiymat"],["sensorInterval","P10–P90 — прогнозный диапазон модели","P10–P90 — model prognoz oralig‘i"],["sensor_columns","В CSV нужны колонки Time и выбранный показатель.","CSV faylda Time va tanlangan ko‘rsatkich ustuni kerak."],["sensor_units","Значения не соответствуют выбранным единицам. Проверьте датчик и файл.","Qiymatlar tanlangan birliklarga mos emas. Sensor va faylni tekshiring."],["sensor_limit","CSV должен быть до 2 МБ и 20 000 строк.","CSV 2 MB va 20 000 qatordan oshmasin."],["sensor_timezone","Укажите часовой пояс в каждой метке времени.","Har bir vaqt belgisida vaqt mintaqasini ko‘rsating."],["sensor_file","Выберите корректный CSV в UTF-8 с числовыми показаниями.","Raqamli o‘lchovlar bilan to‘g‘ri UTF-8 CSV tanlang."],["sensor_short","Нужно минимум 48 пригодных часовых измерений и не менее 80% заполненной истории.","Kamida 48 yaroqli soatlik o‘lchov va tarixning 80% to‘liqligi kerak."],["sensor_duplicate","В файле повторяются метки времени.","Faylda vaqt belgilari takrorlangan."],["sensor_hourly","Измерения должны соответствовать часовой сетке.","O‘lchovlar soatlik to‘rga mos bo‘lishi kerak."],["sensor_unavailable","Модель временно недоступна. Повторите запрос позже.","Model vaqtincha ishlamayapti. Keyinroq qayta urinib ko‘ring."],["model_busy","Модель занята другим запросом. Повторите немного позже.","Model boshqa so‘rov bilan band. Birozdan keyin urinib ko‘ring."],["reviewLabel","Подтверждено при осмотре","Ko‘rikda tasdiqlangan"],["reviewUnknown","Результат осмотра пока неизвестен","Ko‘rik natijasi hali noma’lum"],["review_healthy","Проблем при осмотре не обнаружено","Ko‘rikda muammo aniqlanmadi"],["review_problem","Проблема подтверждена при осмотре","Ko‘rikda muammo tasdiqlandi"],["reviewHelp","Выбирайте результат собственного осмотра. Укажите точку GPS для привязки к тайлу.","O‘z ko‘rigingiz natijasini tanlang. Katakka bog‘lash uchun GPS nuqtasini kiriting."],["reviewNeedsGPS","Для подтверждённого осмотра сначала привяжите место по GPS.","Tasdiqlangan ko‘rik uchun avval GPS joyini belgilang."],["riskTitle","Приоритет осмотра","Ko‘rik ustuvorligi"],["riskAfterScan","Сначала выполните спутниковую проверку.","Avval sun’iy yo‘ldosh tekshiruvini bajaring."],["risk_collecting_labels","Сохраняйте подтверждённые осмотры с GPS. Эти записи и спутниковые измерения нужны для обучения рейтинга тайлов.","Tasdiqlangan GPS ko‘riklarini saqlang. Bu qaydlar va sun’iy yo‘ldosh o‘lchovlari kataklar reytingini o‘rgatish uchun kerak."],["risk_no_observations","Для рейтинга недостаточно измерений.","Reyting uchun o‘lchovlar yetarli emas."],["risk_unavailable","Рейтинг временно недоступен.","Reyting vaqtincha ishlamayapti."],["riskHorizon","Вероятность подтверждения проблемы в следующие 7 дней","Keyingi 7 kunda muammo tasdiqlanish ehtimoli"],["risk_invalid","Некорректные данные измерений.","O‘lchov ma’lumotlari noto‘g‘ri."],["risk_unavailable","Рейтинг временно недоступен.","Reyting vaqtincha ishlamayapti."],["trainingData","Данные для обучения","O‘rgatish uchun ma’lumotlar"],["trainingHelp","Экспорт включает границы полей, GPS осмотров и результаты измерений. Последние 8 проверок каждого поля сохраняются на устройстве до синхронизации.","Eksportda maydon chegaralari, ko‘rik GPS nuqtalari va o‘lchov natijalari bor. Har maydonning oxirgi 8 tekshiruvi sinxronlashgacha qurilmada saqlanadi."],["trainingExport","Скачать журнал и измерения (JSON)","Kundalik va o‘lchovlarni yuklash (JSON)"]]){localization.ru[key]=ru;localization.uz[key]=uz;}
