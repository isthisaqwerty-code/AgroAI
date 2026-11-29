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
