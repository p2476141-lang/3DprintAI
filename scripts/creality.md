# Creality Ender-3 V3: профиль и слайсинг

Добавлен первый не-Bambu профиль в каталог приложения:

- принтер: `Creality Ender-3 V3`, 220×220×250 мм, сопло 0.4;
- материал: `Creality Generic PLA`;
- machine/process/filament — реальные JSON-профили OrcaSlicer v2.2 с разрешённым наследованием;
- слайсинг идёт через тот же OrcaSlicer CLI, что и Bambu.

## Проверка

```powershell
npm run build
npm run test:creality
```

Проверяется:

- принтер есть в `bootstrap.printers` и профиль готов;
- материал есть в каталоге;
- `sliceCurrent({printerId:'creality-ender3-v3', materialId:'creality-generic-pla'})`;
- G-code создаётся, статистика 240 слоёв, 15.6 г;
- валидация не содержит ошибок (остаётся предупреждение про `END_PRINT`, потому что это Klipper-макрос, а не `M104/M84`).

Ожидаемый результат: `slice true`, `status completed`, `validation warning`.

## Как печатать

Приложение режет G-code под Creality. Отправка — вручную через OctoPrint/Moonraker:

1. «Принтеры» → «Другие принтеры» → добавить URL/API-ключ.
2. «Выбрать G-code» → указать файл из проекта.
3. Ввести `ПЕЧАТЬ`.

Прямой `PrintJob` для Creality не создаётся: у приложения нет Bambu-устройства с этим профилем.

## Ограничения

- Это один конкретный профиль, а не «любой принтер».
- Начальный/конечный G-code — vendor-макросы `START_PRINT`/`END_PRINT`; приложение не проверяет их совместимость с конкретной прошивкой.
- Физическая печать на Ender-3 V3 не проверялась.
- Для других моделей нужен импорт профилей Orca (`.opc`/ZIP) или 3MF с встроенным профилем.