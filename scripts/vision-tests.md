# Vision-тест: 5 фото дефектов

Скрипт `scripts/vision-5-tests.mjs` проверяет полный путь:

1. фото добавляется в проект;
2. локальный Vision-анализ определяет дефект;
3. приложение применяет безопасные настройки через `update_print_settings`;
4. проверяется, что значения реально изменились;
5. проверяется, что предложена калибровка.

## Подготовка

Скачайте эталоны в `D:\3dprintAI\.test-images`:

| Файл | Дефект | Источник |
|---|---|---|
| `stringing.jpg` | stringing | https://storage.ghost.io/c/b2/3b/b23bf6af-7a3d-4946-8705-c29933aa46d2/content/images/2026/07/3d-print-stringing.jpg |
| `warping-creality1.png` | warping | https://cdn.creality.com/ow/official/a6aaaf9d-1183-419f-a03b-d1dc2d06da9f.png |
| `layer-shift.png` | layer shift | https://cdn.creality.com/ow/official/29edd872-ca66-44a1-8d83-c3c360f280b5.png |
| `under-extrusion.png` | under-extrusion | https://printingatoms.com/wp-content/uploads/2022/08/Under-Extrusion-1.png |
| `overhang.png` | poor bridging | https://storage.ghost.io/c/b2/3b/b23bf6af-7a3d-4946-8705-c29933aa46d2/content/images/2026/07/hero_floating_layers_failed_overhang.png |

Нужны установленный OrcaSlicer, запущенный Ollama и модели `qwen3.5:4b` и `qwen3-vl:4b-instruct`.

## Запуск

```powershell
npm run build
node scripts/vision-5-tests.mjs
```

Ожидаемый результат:

```text
VISION5 5/5 passed
```

Скрипт создаёт временный профиль, поэтому ваши проекты и принтеры не затрагиваются.
