# nginx-unprivileged runs on port 8080 as a non-root user by default
FROM nginxinc/nginx-unprivileged:1.31-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html style.css app.js demo.html /usr/share/nginx/html/

EXPOSE 8080
