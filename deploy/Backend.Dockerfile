FROM maven:3.9.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY pom.xml ./
COPY im-common ./im-common
COPY im-client ./im-client
COPY im-platform ./im-platform
COPY im-server ./im-server
COPY deploy/maven-settings.xml /tmp/maven-settings.xml
RUN --mount=type=cache,target=/root/.m2/repository mvn -B -ntp -s /tmp/maven-settings.xml -DskipTests package

FROM eclipse-temurin:17-jre-alpine
WORKDIR /app
COPY --from=build /src/im-platform/target/im-platform.jar /app/im-platform.jar
COPY --from=build /src/im-server/target/im-server.jar /app/im-server.jar
ENTRYPOINT ["java","-jar"]
