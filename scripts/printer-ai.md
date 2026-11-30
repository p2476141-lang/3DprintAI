# AI выбирает чужой принтер и режет модель

Проверка связки «ИИ + профили» для не-Bambu принтера.

## Запуск

```powershell
npm run build
npm run test:printer-ai
```

Нужны OrcaSlicer, Ollama и модели `qwen3.5:4b`, `qwen3-vl:4b-instruct`.

## Запрос

> Выбери в проекте принтер prusa-mk4 и материал prusa-generic-pla. Затем нарежь модель через OrcaSlicer. Не запускай физическую печать и не подменяй профиль на Bambu A1.

## Фактический результат

```text
select_printer → done
select_material → done
update_print_settings → done
slice_model → done
printer: prusa-mk4
material: prusa-generic-pla
G-code: 84 мин, 15.9 г, 240 слоёв
Проверка Orca: все 14 явно заданных параметров подтверждены
```

ИИ не выбрал Bambu A1 и не запускал физическую печать. Это проверяет не только наличие профилей Prusa, но и то, что AI-инструменты `select_printer`/`select_material`/`slice_model` реально работают с чужим профилем.

## Ограничения

- Это Prusa MK4, а не «любой принтер».
- Физическая печать не проверялась.
- Для нового бренда профиль должен быть добавлен в каталог (сейчас Bambu, Creality, Prusa).