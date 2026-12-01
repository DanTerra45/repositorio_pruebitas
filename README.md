# repositorio_pruebitas

Repositorio de ejercicios para ejecutar pruebas y commits reales y consultar sus resultados en TDDLab con Neon.

Los scripts y hooks proceden de [TDDLabBDBaseProject, revisión `09fd0ad`](https://github.com/DanTerra45/TDDLabBDBaseProject/tree/09fd0ada6432b2a5e22d0b936d8db3f6ca2024e1). El proyecto base se mantiene por separado; los ejercicios se realizan aquí.

## Inicio del ejercicio

Usa Node.js 24. Desde la raíz del proyecto:

```sh
CYPRESS_INSTALL_BINARY=0 npm ci
```

Esto instala Jest y activa los hooks de Git sin descargar el navegador de Cypress.
Si todavía no tienes `.env`, créalo a partir de `.env.example` y configura el token del backend de pruebas. Ambos proyectos deben usar `DanTerra45/repositorio_pruebitas`: `TDD_REPOSITORY` en este ejercicio y `TDD_INGESTION_REPOSITORY` en el backend. Reinicia el backend después de modificar su configuración.

Con el backend local ejecutándose:

```sh
git switch -c practica/sumas
npm test
```

Añade casos en `src/sumador.test.js` y ejecuta `npm test` de nuevo. Cuando quieras confirmar esos cambios:

```sh
git add src/sumador.test.js
git commit -m "test: cubrir sumas con cero y negativos"
git push -u origin practica/sumas
```

El hook incorpora los ciclos pendientes en `script/tdd-events/` y envía su asociación con el commit. Comprueba `TDD sincronizado` para confirmar el envío; que Jest pase por sí solo no confirma que la API haya recibido los datos.

La gráfica local está en [TDDLab: repositorio_pruebitas](http://localhost:5173/graph?repoOwner=DanTerra45&repoName=repositorio_pruebitas).
La integración continua valida las pruebas con Jest; el envío a la API local se realiza desde el entorno donde está configurado `.env`.

## Scripts de TDDLabBDBaseProject

Variante de desarrollo del proyecto base de TDDLab. Conserva cada ejecución con
un identificador único y vincula sus ciclos al commit que los incorpora, sin
reescribir commits después de crearlos. El proyecto base original conserva su
flujo con archivos JSON.

Se recomienda Node.js 24. La versión mínima es Node.js 20.12.

```sh
npm install
npm test
npm run test:telemetry
```

`npm test` ejecuta Jest una vez y conserva su código de salida. Las ejecuciones
pendientes se guardan dentro del directorio local de Git y se separan por rama.
Los ensayos automatizados crean repositorios temporales. El template se entrega
sin ejecuciones de desarrollo precargadas.
El siguiente commit incorpora su ciclo en `script/tdd-events/`. Los merges
conservan los archivos de los ciclos de ambas ramas.

## Sincronización con el backend

Copia `.env.example` como `.env` y configura:

- `TDD_API_URL`: endpoint del backend, terminado en `/api/TDDCycles/events`.
- `TDD_API_TOKEN`: token de ingesta del entorno de desarrollo.
- `TDD_REPOSITORY`: `owner/repository` de esta práctica.

El backend debe tener aplicadas las migraciones de eventos y usar
`TDD_INGESTION_ENABLED=true`. El token queda limitado al repositorio configurado por el
backend. Las credenciales PostgreSQL se configuran únicamente en el servidor.

`npm test` guarda cada ejecución y la envía a la API. Al confirmar un commit, el
hook envía su SHA, sus padres, sus métricas de cambios y los identificadores de
las ejecuciones incluidas. Las ejecuciones pendientes todavía no aparecen en
el historial público de commits. Los merges se sincronizan también desde
`post-merge`.

Si la API falla, los datos locales permanecen disponibles. El fallo de envío
no cambia el resultado de Jest ni reescribe el commit. Para reintentar:

```sh
npm run tdd:sync
```

La sincronización agrupa hasta 100 ejecuciones o 20 commits por petición y
divide también los lotes por tamaño para admitir mensajes largos. Recuerda
los envíos confirmados dentro del directorio local de Git. Si ese cursor se
daña, reconstruye los envíos desde los ciclos y pendientes disponibles. La API
reconoce los identificadores para que repetir una petición no duplique datos.
Si el mismo UUID o SHA llega con datos contradictorios, devuelve `409` y
conserva el registro original.
El token no se guarda en esos registros ni en los archivos de ciclos.

Las consultas de las gráficas pertenecen al módulo de lectura de TDDLab, que
debe usar las vistas vigentes definidas por la ingesta. Esta variante conserva
el proyecto base original que genera JSON.

## Compatibilidad con archivos JSON

Para revisar el formato público compatible con TDDLab:

```sh
npm run tdd:preview -- --no-legacy
npm run tdd:export -- <carpeta-nueva-fuera-del-repo> <url-https-del-repo> --no-legacy
```

Si se conserva un historial anterior a la captura por eventos, sustituye
`--no-legacy` por `--legacy <SHA-completo-del-punto-de-corte>` y reutiliza el mismo
punto de corte en los siguientes exports.

Los exports públicos incluyen únicamente ciclos confirmados. La vista local
incluye también las ejecuciones pendientes de la rama actual. Los nodos sin
pruebas sirven como contexto del grafo y no reciben ejecuciones inventadas.

## Cambios de historial y recuperación

Se conservan los ciclos de ramas independientes y los merges normales.
Rebase, amend, `git merge --squash` y rebase interactivo con `--autosquash`
conservan los UUID y los resultados, incluso después de sincronizar los commits.
El backend mantiene las asociaciones anteriores como auditoría y expone una
proyección vigente sin repetir ejecuciones ni métricas. Un squash agrupa los
ciclos en el commit final e incluye las pruebas ejecutadas antes de confirmarlo.

El [hook `post-rewrite` de Git](https://git-scm.com/docs/githooks#_post_rewrite)
informa los SHA anteriores y nuevos. Para `merge --squash`, los hooks registran
la procedencia de los commits integrados. Cada operación recibe un UUID y queda
guardada dentro del directorio local de Git. Estos registros se conservan después
del envío y se confirman por destino: permiten reintentar, cambiar de API o
recuperar un cursor de envíos corrupto sin rehacer asociaciones ya superadas.

Una reescritura concurrente incompatible devuelve `409` y conserva la versión
aceptada; requiere revisar la divergencia y las operaciones pendientes. Un clon
antiguo puede reenviar registros conocidos sin restaurar versiones anteriores.
Los commits y hooks nuevos deben conservarse al compartir la práctica. Las
reescrituras realizadas fuera de estos hooks no se deducen automáticamente.

Cada ejecución conserva la rama donde empezó. Si una rama se renombra o se
elimina con ejecuciones pendientes, cambia a la rama de destino y ejecuta:

```sh
npm run tdd:recover -- --from feature/nombre-anterior
```

El comando recupera los pendientes locales conservando sus UUID, resultados
y rama de origen. El próximo commit los incorpora desde la rama de destino.
Una recuperación interrumpida puede retomarse; si encuentra el mismo UUID con
datos distintos, conserva el origen y comunica el conflicto.

Cambiar de rama mientras Jest trabaja mantiene la ejecución pendiente en la
rama donde empezó. También se comprueba que abortar un rebase con conflicto
conserva sus ciclos y pendientes.
