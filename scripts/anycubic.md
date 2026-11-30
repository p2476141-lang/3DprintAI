# Anycubic Kobra 3: профиль и слайсинг

Третий не-Bambu профиль:

- принтер: `Anycubic Kobra 3`, 255×255×260 мм, сопло 0.4;
- материал: `Anycubic PLA`;
- machine/process/filament — реальные JSON-профили OrcaSlicer v2.2 с разрешённым наследованием;
- vendor Klipper start/end G-code.

## Проверка

```powershell
npm run build
npm run test:anycubic
```

Ожидаемый результат: `slice true`, `status completed`, `validation warning`.

Предупреждения:

- `bed_temperature`: профиль Anycubic печатает PLA при 45 °C, материал в каталоге заявлен 60 °C;
- `no_end_commands`: Klipper end-макрос не в последних 120 строках.

## Важная поправка

В machine-профиле Anycubic `bed_exclude_area` задана несколькими пересекающимися полигонами; OrcaSlicer из-за этого отказывался резать модель по центру («too close to exclusion area»). Для Anycubic зона исключения отключена, в `profileNotes` добавлено предупреждение. Размещение модели нужно проверять вручную.

## Ограничения

- Это конкретный профиль, не «любой принтер».
- Физическая печать не проверялась.
- Отправка G-code — через OctoPrint/Moonraker вручную.