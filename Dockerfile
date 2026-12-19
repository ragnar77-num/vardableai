FROM python:3.11-slim

WORKDIR /app

RUN pip install --no-cache-dir flask

COPY index.html /app/index.html
COPY app.py /app/app.py

ENV PORT=10000
EXPOSE 10000

CMD ["python", "app.py"]
