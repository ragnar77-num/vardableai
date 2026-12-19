# Dockerfile
FROM python:3.11-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1

RUN pip install --no-cache-dir flask requests

COPY . .

EXPOSE 10000

CMD ["python", "app.py"]
