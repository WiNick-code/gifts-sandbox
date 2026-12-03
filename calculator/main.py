from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import List, Optional

app = FastAPI(title="Gifts Calculator & Layout Validator API", version="2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "*"],  # Разрешаем наш фронтенд
    allow_credentials=True,
    allow_methods=["*"],  # Разрешаем POST, GET, OPTIONS и т.д.
    allow_headers=["*"],  # Разрешаем любые заголовки (включая Content-Type)
)

# --- МОДЕЛИ ДАННЫХ ---

class LayoutInfo(BaseModel):
    """Метаданные макета. Устарело: реальная проверка PDF по техтребованиям —
    в модуле layout/ бэкенда (парсит файл и сверяет с каталогом ТТ gifts.ru);
    здесь поля оставлены для обратной совместимости."""
    file_format: str = Field("pdf", description="Расширение файла: pdf, ai, cdr, jpg, png")
    dpi: int = Field(300, description="Разрешение растровых изображений (dpi)")
    has_transparency: bool = Field(False, description="Есть ли прозрачность в макете")
    has_gradients: bool = Field(False, description="Есть ли градиенты, тени или эффекты")
    min_line_thickness_mm: float = Field(0.5, description="Минимальная толщина линии в макете (мм)")
    min_letter_height_mm: float = Field(5.0, description="Минимальная высота букв в макете (мм)")

class CalculationRequest(BaseModel):
    product_id: int
    print_method: str  # 'silk', 'laser', 'dtf', 'embroidery'
    quantity: int
    colors: int = Field(1, ge=1, le=4, description="Количество цветов нанесения")
    # Макет опционален: проверка макетов живёт в backend (модуль layout/), а цена
    # нанесения считается и без макета — его прикладывают в корзине отдельно.
    layout: Optional[LayoutInfo] = None

class ValidationResult(BaseModel):
    is_valid: bool
    errors: List[str]
    warnings: List[str]

class CalculationResponse(BaseModel):
    product_id: int
    print_method_name: str
    quantity: int
    price_per_unit: float
    total_price: float
    setup_fee: float
    production_days: int
    currency: str = "RUB"
    # Только когда клиент прислал layout (устаревший путь); при проверке макетов
    # модулем layout/ валидация сюда не приходит.
    layout_validation: Optional[ValidationResult] = None

# --- РЕАЛЬНАЯ БАЗА ЗНАНИЙ (из gifts.ru/specifications) ---

PRINTING_RULES = {
    "silk": {
        "name": "Шелкография (1 цвет)",
        "min_line_mm": 0.3,
        "min_gap_mm": 0.3,
        "min_letter_mm": 0.3,
        "allowed_formats": ["pdf"], # С января 2016 только PDF
        "no_transparency": True,
        "no_gradients": True,
        "min_qty_for_free_setup": 100,
        "base_price": 45.0,
        "color_price": 15.0,
        "setup_fee": 1500.0,
        "days": 5
    },
    "laser": {
        "name": "Лазерная гравировка",
        "min_line_mm": 0.1,
        "min_gap_mm": 0.2,
        "min_letter_mm": 2.0,
        "allowed_formats": ["pdf", "ai", "cdr", "svg"],
        "no_transparency": False, # Для вектора не критично
        "no_gradients": False,
        "min_qty_for_free_setup": 0,
        "base_price": 120.0,
        "color_price": 0.0,
        "setup_fee": 0.0,
        "days": 3
    },
    "dtf": {
        "name": "Печать DTF (полноцвет)",
        "min_line_mm": 0.6,
        "min_gap_mm": 0.6,
        "min_letter_mm": 2.0,
        "allowed_formats": ["pdf", "ai", "cdr", "png", "jpg"],
        "no_transparency": False, # DTF поддерживает выворотку и белый цвет
        "no_gradients": False, # DTF это полноцвет CMYK
        "min_qty_for_free_setup": 50,
        "base_price": 180.0,
        "color_price": 0.0,
        "setup_fee": 800.0,
        "days": 4
    },
    "embroidery": {
        "name": "Вышивка",
        "min_line_mm": 1.0,
        "min_gap_mm": 1.2,
        "min_letter_mm": 5.0,
        "allowed_formats": ["pdf", "ai", "cdr", "dst", "pes"],
        "no_transparency": True,
        "no_gradients": True,
        "min_qty_for_free_setup": 30,
        "base_price": 250.0,
        "color_price": 30.0,
        "setup_fee": 2000.0,
        "days": 7
    }
}

# --- ЛОГИКА ВАЛИДАЦИИ МАКЕТА ---

def validate_layout(layout: LayoutInfo, method: str) -> ValidationResult:
    rules = PRINTING_RULES.get(method)
    if not rules:
        return ValidationResult(is_valid=False, errors=["Неизвестный метод нанесения"], warnings=[])

    errors = []
    warnings = []

    # 1. Проверка формата (строгое требование gifts.ru: PDF)
    if layout.file_format.lower() != "pdf":
        errors.append(f"Недопустимый формат '{layout.file_format}'. С 2016 года принимаются только файлы в формате PDF (сохраненные из CorelDRAW/Illustrator).")

    # 2. Общие технологические запреты
    if rules["no_transparency"] and layout.has_transparency:
        errors.append("В макете обнаружена прозрачность. Для этого метода нанесения все объекты должны быть переведены в кривые/сплошные цвета без прозрачности.")
    
    if rules["no_gradients"] and layout.has_gradients:
        errors.append("В макете обнаружены градиенты, тени или эффекты (линзы). Они недопустимы для данного метода нанесения.")

    # 3. Проверка геометрических ограничений
    if layout.min_line_thickness_mm < rules["min_line_mm"]:
        errors.append(f"Слишком тонкие линии: {layout.min_line_thickness_mm} мм. Минимальная толщина для метода '{rules['name']}': {rules['min_line_mm']} мм.")

    if layout.min_letter_height_mm < rules["min_letter_mm"]:
        errors.append(f"Слишком мелкие буквы: {layout.min_letter_height_mm} мм. Минимальная высота букв для '{rules['name']}': {rules['min_letter_mm']} мм.")

    # 4. Проверка DPI для растровых форматов (если бы они прошли фильтр формата)
    if layout.file_format.lower() in ["jpg", "png"] and layout.dpi < 300:
        warnings.append(f"Разрешение растрового изображения {layout.dpi} dpi. Технологическое требование: не менее 300 dpi в масштабе 1:1.")

    is_valid = len(errors) == 0
    return ValidationResult(is_valid=is_valid, errors=errors, warnings=warnings)


# --- API ENDPOINTS ---

@app.post("/api/calculate", response_model=CalculationResponse)
def calculate(request: CalculationRequest):
    # Валидация макета — только если клиент прислал метаданные (устаревший путь):
    # настоящая проверка PDF по техтребованиям делает модуль layout/ на бэкенде.
    validation = validate_layout(request.layout, request.print_method) if request.layout else None

    # 2. Расчет стоимости: цена нанесения не зависит от макета
    rules = PRINTING_RULES[request.print_method]
    
    unit_price = rules["base_price"] + (rules["color_price"] * request.colors)
    setup_fee = rules["setup_fee"] if request.quantity < rules["min_qty_for_free_setup"] else 0.0
    total_price = (unit_price * request.quantity) + setup_fee
    
    return CalculationResponse(
        product_id=request.product_id,
        print_method_name=rules["name"],
        quantity=request.quantity,
        price_per_unit=unit_price,
        total_price=total_price,
        setup_fee=setup_fee,
        production_days=rules["days"],
        currency="RUB",
        layout_validation=validation
    )

@app.get("/health")
def health_check():
    return {"status": "ok", "service": "calculator", "version": "2.0 (Real Specs)"}