# Prusa MK4: профиль и слайсинг

Второй не-Bambu профиль в каталоге:

- принтер: `Prusa MK4`, 250×210×220 мм, сопло 0.4;
- материал: `Prusa Generic PLA`;
- machine/process/filament — реальные JSON-профили OrcaSlicer v2.2 с разрешённым наследованием;
- vendor start/end G-code сохраняется (Marlin `M862` checks, `M600` для смены).

## Проверка

```powershell
npm run build
npm run test:prusa
```

Ожидаемый результат: `slice true`, `status completed`, 240 слоёв, ~16 г, `validation warning`.

Предупреждения ожидаемы:

- `xy_outside_bed`: стартовый G-code Prusa паркуется в Y −4 мм;
- `bed_temperature`: профиль Prusa печатает PLA при 45 °C, материал в каталоге заявлен 60 °C;
- `no_end_commands`: end-макрос `END_PRINT`/`M84` не в последних 120 строках.

Ошибок нет. Физическая печать не проверялась.

## Ограничения

- Это конкретный профиль, а не «любой принтер».
- G-code не проверяется под конкретную прошивку/кинематику.
- Отправка — через OctoPrint/Moonraker вручную; `PrintJob` для не-Bambu не создаётся.