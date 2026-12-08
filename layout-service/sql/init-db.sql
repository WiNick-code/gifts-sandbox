-- Отдельная база модуля проверки макетов в общем PostgreSQL стенда (docker-compose).
-- PostgreSQL выполняет этот скрипт один раз — при первой инициализации тома данных.
-- Таблицы модуль создаёт сам при старте (layout-service/sql/schema.sql).
CREATE DATABASE gifts_layout;
