# Многокрасочный тест

Проверяет полный путь для 3MF, в котором уже назначены extruder’ы:

1. импорт 3MF и чтение `Metadata/model_settings.config`;
2. определение `maxExtruder` и цветов;
3. передача исходного 3MF в OrcaSlicer, а не одноцветного STL;
4. четыре filament-профиля и AMS-макросы;
5. проверка G-code: `T0…T3`, `M620`, `FLUSH_START`, `WIPE_TOWER_START`;
6. разбор матрицы прочистки 4×4;
7. создание задания с `amsMapping: [0,1,2,3]`;
8. отображение таблицы прочистки в интерфейсе.

## Требования

- OrcaSlicer с `resources/handy_models/OrcaBadge.3mf`;
- Bambu Studio с профилями A1 и AMS-шаблонами (`change_filament_gcode`);
- Windows.

## Запуск

```powershell
npm run build
npm run test:multicolor
```

Ожидаемый результат:

- `slice true`;
- матрица `4×4` с ненулевыми переходами;
- `Prime tower` в статистике;
- `amsMapping: [0,1,2,3]`;
- `purge table rows 4`.

Скриншот: `screenshots/multicolor-purge.png`.

## Ограничения

- Тест проверяет G-code и AMS-payload, но **не физическую смену филамента**. Для «100%» нужна реальная 4-цветная печать.
- Поддерживается исходный 3MF с назначенными extruder’ами. После поворота, масштаба, ремонта или Cut исходный 3MF больше не соответствует геометрии — нужен повторный импорт.
- Нужны профили Bambu Studio с AMS-макросами. Без них приложение честно откажется резать multi-color, а не сделает вид.