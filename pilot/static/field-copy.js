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
