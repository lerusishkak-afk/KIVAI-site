# KIVAI Calendar API

Серверная часть страницы предзаказа. Она хранит заказы, закрывает секреты Ozon и Prodamus от браузера и отдаёт фронтенду безопасные публичные данные.

## Timeweb App Platform

- Тип: Backend → Node.js → Express
- Путь до директории проекта: `/backend`
- Команда запуска: `npm start`
- Health check: `/health`
- Рабочий домен: `api.kivaiprod.ru`
- Секреты загружаются только через переменные Timeweb из `.env.example`

## Что осталось подключить

1. Создать PostgreSQL в российском регионе Timeweb и передать `DATABASE_URL`.
2. Сохранить Ozon `client_id` и `client_secret` в переменных приложения.
3. Реализовать фоновую синхронизацию `/v1/delivery-point/list` + `/v1/delivery-point/info` в таблицу `pickup_points`.
4. Добавить URL платёжной страницы и секрет Prodamus, затем включить проверку подписи webhook.
5. После подтверждённой оплаты вызывать Ozon `/v1/order/checkout`, затем `/v1/order/create`.

До выполнения пунктов 1–4 сервер намеренно не создаёт реальные платежи и заказы доставки.
