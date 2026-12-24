FROM maven:3.9.9-eclipse-temurin-17 AS build
WORKDIR /src
COPY pom.xml ./
COPY im-common ./im-common
COPY im-client ./im-client
COPY im-platform ./im-platform
COPY im-server ./im-server
COPY deploy/maven-settings.xml /tmp/maven-settings.xml
RUN --mount=type=cache,target=/root/.m2/repository mvn -B -ntp -s /tmp/maven-settings.xml -DskipTests package

# 独立检查镜像只使用项目自身编译出的测试类和运行依赖。
FROM build AS transaction-check
WORKDIR /check
RUN jar xf /src/im-platform/target/im-platform.jar BOOT-INF/lib BOOT-INF/classes
ENTRYPOINT ["java","-cp","/src/im-platform/target/test-classes:BOOT-INF/classes:BOOT-INF/lib/*","com.bx.implatform.delivery.TransactionProbe"]

FROM eclipse-temurin:17-jre-alpine
WORKDIR /app
COPY --from=build /src/im-platform/target/im-platform.jar /app/im-platform.jar
COPY --from=build /src/im-server/target/im-server.jar /app/im-server.jar
ENTRYPOINT ["java","-jar"]
