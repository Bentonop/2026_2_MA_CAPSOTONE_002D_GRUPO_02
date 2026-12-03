# Registro de actualizaciones — Cuerpo y Alma

## 2026-12-02

Actualización enfocada en mejorar la gestión de pagos, la administración de alumnos, la adquisición de planes y la cancelación de reservas de clases.

### 1. Historial de pagos y exportación de reportes

- Se reemplazó la exportación del último pago por alumno por un historial que genera una fila independiente por cada pago aprobado, asociado al plan y a la suscripción correspondiente.
- Se mantienen los registros de suscripciones activas o vencidas sin pago asociado y de alumnos sin plan.
- Se eliminaron las columnas redundantes `Nombre Completo`, `Estado Último Pago` y `Tarjeta` del reporte principal. Se mantuvieron los nombres y apellidos por separado.
- Se actualizaron los encabezados para identificar el plan, monto, método de pago y fecha y hora de cada transacción.
- Se corrigió la exportación de montos mediante `toClpInteger`, utilizando valores enteros en pesos chilenos (CLP) para evitar interpretaciones decimales incorrectas en Excel.
- Se actualizaron los mensajes de descarga para indicar la cantidad de registros exportados. Los reportes se generan en CSV compatible con Excel.

### 2. Corrección del flujo de pagos Webpay y transferencias

- Se eliminó la creación anticipada de pagos y suscripciones pendientes al iniciar una transacción Webpay. El contexto de compra se conserva firmado durante la redirección a Transbank.
- Se modificó el retorno de Webpay para registrar el pago aprobado y activar la suscripción únicamente cuando Transbank autoriza la transacción.
- Se incorporó una comprobación de idempotencia por token para evitar registros duplicados ante retornos repetidos.
- Los intentos Webpay anulados o rechazados dejan de generar registros de pagos pendientes; los pendientes antiguos se excluyen de las vistas y se contempla su limpieza por token en el retorno correspondiente.
- Se ajustaron las vistas de pagos pendientes, historial del alumno y exportaciones para excluir intentos Webpay no aprobados. La revisión manual de pagos pendientes queda reservada a las transferencias bancarias.

### 3. Correcciones del dashboard administrativo

- Se ajustaron los indicadores de pagos por aprobar para contabilizar únicamente pagos pendientes ajenos a Webpay.
- Se corrigió la sección de últimos pagos registrados para mostrar pagos aprobados y transferencias pendientes.
- Se modificó el indicador de planes más populares para considerar únicamente suscripciones activas.
- Se corrigió la visualización de valores reales en cero, evitando que sean reemplazados por cifras de demostración cuando existen datos reales.

### 4. Simplificación de la administración de alumnos

- Se eliminó el botón `Descargar Excel Pagos` de la pestaña Pagos Pendientes y la lógica de exportación asociada exclusivamente a ese botón.
- Se eliminó el botón amarillo `+ Plan` de las tarjetas del directorio de alumnos.
- Se conservaron las funciones de historial, eliminación de alumnos y descarga del directorio, junto con las exportaciones del dashboard.

### 5. Gestión, ordenamiento y renovación de planes

- Se ajustó la sección `Mis planes` para mostrar únicamente las suscripciones en estado activo, ocultando los registros históricos.
- Se implementó el ordenamiento alternado de los planes disponibles por precio, de menor a mayor y de mayor a menor, mediante el botón `Filtrar`.
- Se deshabilitó la adquisición de un mismo plan cuando el alumno ya cuenta con una suscripción vigente o tiene una transferencia pendiente de revisión para ese plan.
- Se incorporó una validación adicional en el endpoint de creación de pagos Webpay para impedir la compra de un plan que ya se encuentra vigente.
- Se reutilizó `calcularVigenciaPlan` para permitir nuevamente la adquisición del plan una vez vencido, al reevaluar su vigencia, independientemente del medio de pago utilizado.
- Se confirmó que el rechazo de una transferencia deja de bloquear la adquisición del plan.

### 6. Cancelación de reservas y devolución de créditos

- Se implementó el endpoint de servidor `/api/reservas/cancelar` para gestionar las cancelaciones sin depender de modificaciones directas desde el navegador, evitando los bloqueos de las políticas RLS descritos durante el desarrollo.
- Se incorporaron validaciones de autenticación, titularidad de la reserva, estado confirmado y horario de inicio de la clase.
- Se implementó el recálculo de cupos inscritos a partir de las reservas confirmadas y presentes, liberando el cupo al cancelar.
- Las cancelaciones realizadas con dos horas o más de anticipación liberan el cupo y devuelven un crédito a la suscripción activa vigente del alumno.
- Las cancelaciones realizadas con menos de dos horas de anticipación liberan el cupo sin devolución de crédito.
- Se incorporó un modal de confirmación que informa si corresponde o no el reembolso y solicita confirmación explícita para cancelar sin reembolso.
- Se mantiene el bloqueo de cancelación cuando la clase ya comenzó y se actualizaron los textos informativos en las secciones Mis Clases y Explorar.

### Validaciones técnicas registradas

- Comprobación de tipos con `npx tsc --noEmit`, reportada sin errores después de las modificaciones.
- Comprobaciones de ESLint sobre los archivos específicos de exportación, Webpay, tienda y el nuevo endpoint de cancelación, reportadas sin errores ni advertencias.

Este registro documenta los cambios reportados como implementados durante la sesión de desarrollo. No constituye una verificación independiente del repositorio ni de su despliegue en producción.
