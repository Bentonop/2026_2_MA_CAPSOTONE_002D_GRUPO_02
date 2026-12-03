-- Ciclo de vida automático y manual de clases + corrección de asistencia.
-- Reglas:
-- 1) Inicio automático: si el profesor no inicia la clase, pasa de 'programada' a 'en_curso'
--    5 minutos después de fecha_hora_inicio (si aún no expira el margen de cierre).
-- 2) Finalización manual o automática: botón "Finalizar clase" o cierre automático 5 minutos
--    después de fecha_hora_fin. Al finalizar, los alumnos en 'confirmada' pasan a 'ausente'
--    y quienes están en 'presente' o 'cancelada' mantienen su estado.
-- 3) Corrección posterior: el profesor (o admin) puede corregir asistencia Presente <-> Ausente.

BEGIN;

CREATE SCHEMA IF NOT EXISTS capstone_privado;
REVOKE ALL ON SCHEMA capstone_privado FROM PUBLIC, anon, authenticated;

-- Función centralizada e idempotente para cerrar una clase y actualizar reservas confirmadas a ausentes.
CREATE OR REPLACE FUNCTION capstone_privado.finalizar_clase_y_asistencias(p_clase_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_clase public.clase%ROWTYPE;
    v_ausentes integer := 0;
BEGIN
    SELECT * INTO v_clase
    FROM public.clase
    WHERE id_clase = p_clase_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'ok', false,
            'codigo', 'CLASE_NO_EXISTE',
            'mensaje', 'La clase no existe.'
        );
    END IF;

    IF v_clase.estado_clase = 'cancelada' THEN
        RETURN jsonb_build_object(
            'ok', false,
            'codigo', 'CLASE_CANCELADA',
            'estado_clase', 'cancelada',
            'mensaje', 'La clase fue cancelada.'
        );
    END IF;

    -- Idempotencia: si ya estaba finalizada, no reprocesa ni modifica estados
    IF v_clase.estado_clase = 'finalizada' THEN
        RETURN jsonb_build_object(
            'ok', true,
            'ya_finalizada', true,
            'estado_clase', 'finalizada',
            'ausentes_marcados', 0
        );
    END IF;

    UPDATE public.clase
    SET estado_clase = 'finalizada'
    WHERE id_clase = p_clase_id
      AND estado_clase IN ('programada', 'en_curso');

    -- Pasar únicamente reservas 'confirmada' a 'ausente'; 'presente' y 'cancelada' permanecen intactas
    UPDATE public.reserva
    SET estado_reserva = 'ausente'
    WHERE id_clase = p_clase_id
      AND estado_reserva = 'confirmada';

    GET DIAGNOSTICS v_ausentes = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'ya_finalizada', false,
        'estado_clase', 'finalizada',
        'ausentes_marcados', v_ausentes
    );
END;
$func$;

REVOKE ALL ON FUNCTION capstone_privado.finalizar_clase_y_asistencias(integer) FROM PUBLIC, anon, authenticated;

-- Sincronización automática ejecutada por pg_cron cada minuto (y reutilizable de forma segura)
CREATE OR REPLACE FUNCTION public.sincronizar_ciclo_vida_clases()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_clase_id integer;
    v_finalizadas integer := 0;
    v_iniciadas integer := 0;
    v_res jsonb;
BEGIN
    -- 1. Auto-finalizar clases cuyo horario de término + 5 minutos ya se cumplió
    FOR v_clase_id IN
        SELECT id_clase
        FROM public.clase
        WHERE estado_clase IN ('programada', 'en_curso')
          AND fecha_hora_fin + interval '5 minutes' <= now()
        ORDER BY fecha_hora_inicio ASC
    LOOP
        v_res := capstone_privado.finalizar_clase_y_asistencias(v_clase_id);
        IF COALESCE((v_res->>'ok')::boolean, false) AND NOT COALESCE((v_res->>'ya_finalizada')::boolean, false) THEN
            v_finalizadas := v_finalizadas + 1;
        END IF;
    END LOOP;

    -- 2. Auto-iniciar clases que pasaron 5 minutos desde su inicio y aún están dentro de su ventana activa
    UPDATE public.clase
    SET estado_clase = 'en_curso'
    WHERE estado_clase = 'programada'
      AND fecha_hora_inicio + interval '5 minutes' <= now()
      AND fecha_hora_fin + interval '5 minutes' > now();

    GET DIAGNOSTICS v_iniciadas = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'iniciadas', v_iniciadas,
        'finalizadas', v_finalizadas
    );
END;
$func$;

REVOKE ALL ON FUNCTION public.sincronizar_ciclo_vida_clases() FROM PUBLIC, anon, authenticated;

-- Envoltorio seguro para sincronizar desde la app si el tick de 1 minuto de pg_cron aún no ha corrido
CREATE OR REPLACE FUNCTION public.sincronizar_clases_activas()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
BEGIN
    IF auth.uid() IS NOT NULL THEN
        PERFORM public.sincronizar_ciclo_vida_clases();
    END IF;
END;
$func$;

REVOKE ALL ON FUNCTION public.sincronizar_clases_activas() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sincronizar_clases_activas() TO authenticated;

-- RPC manual para iniciar clase (RF: botón Comenzar Clase con validación de ventana de cierre +5 min)
CREATE OR REPLACE FUNCTION public.iniciar_clase_docente(p_clase_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_usuario uuid := auth.uid();
    v_es_admin boolean := false;
    v_clase public.clase%ROWTYPE;
BEGIN
    IF v_usuario IS NULL THEN
        RAISE EXCEPTION 'Sesión requerida.' USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_usuario AND p.role = 'administrador' AND p.active IS TRUE
    ) INTO v_es_admin;

    SELECT * INTO v_clase
    FROM public.clase
    WHERE id_clase = p_clase_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'codigo', 'CLASE_NO_EXISTE', 'mensaje', 'La clase no existe.');
    END IF;

    IF NOT v_es_admin AND v_clase.id_profesor IS DISTINCT FROM v_usuario THEN
        RAISE EXCEPTION 'Solo el docente asignado o administración puede iniciar esta clase.' USING ERRCODE = '42501';
    END IF;

    IF v_clase.estado_clase = 'cancelada' THEN
        RETURN jsonb_build_object('ok', false, 'codigo', 'CLASE_CANCELADA', 'estado_clase', 'cancelada', 'mensaje', 'No es posible iniciar una clase cancelada.');
    END IF;

    IF v_clase.estado_clase = 'finalizada' THEN
        RETURN jsonb_build_object('ok', false, 'codigo', 'CLASE_FINALIZADA', 'estado_clase', 'finalizada', 'mensaje', 'Esta clase ya fue finalizada.');
    END IF;

    -- Si ya pasaron más de 5 minutos desde el horario de término, se cierra automáticamente en vez de abrirse
    IF v_clase.fecha_hora_fin + interval '5 minutes' <= now() THEN
        PERFORM capstone_privado.finalizar_clase_y_asistencias(p_clase_id);
        RETURN jsonb_build_object(
            'ok', false,
            'codigo', 'CLASE_EXPIRADA',
            'estado_clase', 'finalizada',
            'mensaje', 'La clase superó los 5 minutos posteriores a su término y se cerró automáticamente.'
        );
    END IF;

    IF v_clase.estado_clase = 'en_curso' THEN
        RETURN jsonb_build_object('ok', true, 'ya_iniciada', true, 'estado_clase', 'en_curso');
    END IF;

    UPDATE public.clase
    SET estado_clase = 'en_curso'
    WHERE id_clase = p_clase_id
      AND estado_clase = 'programada';

    RETURN jsonb_build_object('ok', true, 'ya_iniciada', false, 'estado_clase', 'en_curso');
END;
$func$;

REVOKE ALL ON FUNCTION public.iniciar_clase_docente(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.iniciar_clase_docente(integer) TO authenticated;

-- RPC manual para finalizar clase (RF01: reutiliza la misma lógica centralizada e idempotente)
CREATE OR REPLACE FUNCTION public.finalizar_clase_docente(p_clase_id integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_usuario uuid := auth.uid();
    v_es_admin boolean := false;
    v_clase public.clase%ROWTYPE;
BEGIN
    IF v_usuario IS NULL THEN
        RAISE EXCEPTION 'Sesión requerida.' USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_usuario AND p.role = 'administrador' AND p.active IS TRUE
    ) INTO v_es_admin;

    SELECT * INTO v_clase
    FROM public.clase
    WHERE id_clase = p_clase_id
    FOR SHARE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'codigo', 'CLASE_NO_EXISTE', 'mensaje', 'La clase no existe.');
    END IF;

    IF NOT v_es_admin AND v_clase.id_profesor IS DISTINCT FROM v_usuario THEN
        RAISE EXCEPTION 'Solo el docente asignado o administración puede finalizar esta clase.' USING ERRCODE = '42501';
    END IF;

    RETURN capstone_privado.finalizar_clase_y_asistencias(p_clase_id);
END;
$func$;

REVOKE ALL ON FUNCTION public.finalizar_clase_docente(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalizar_clase_docente(integer) TO authenticated;

-- Actualizar registrar_asistencia_docente para bloquear clases finalizadas (que usan corrección explícita)
CREATE OR REPLACE FUNCTION public.registrar_asistencia_docente(
    p_clase_id integer,
    p_reserva_id integer,
    p_token_qr text DEFAULT NULL
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_docente uuid := auth.uid();
    v_clase public.clase%ROWTYPE;
    v_estado_reserva text;
    v_ingreso timestamptz;
BEGIN
    SELECT * INTO v_clase
    FROM public.clase
    WHERE id_clase = p_clase_id AND id_profesor = v_docente
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Solo el docente asignado puede registrar asistencia.' USING ERRCODE = '42501';
    END IF;

    IF v_clase.estado_clase = 'cancelada' THEN
        RAISE EXCEPTION 'La clase está cancelada.';
    END IF;

    IF v_clase.estado_clase = 'finalizada' THEN
        RAISE EXCEPTION 'La clase ya finalizó. Usa la opción de corrección de asistencia.';
    END IF;

    IF p_token_qr IS NULL AND v_clase.estado_clase = 'programada'
       AND v_clase.fecha_hora_inicio > now() THEN
        RAISE EXCEPTION 'Comienza la clase antes de marcar asistencia manual.';
    END IF;

    SELECT estado_reserva INTO v_estado_reserva
    FROM public.reserva
    WHERE id_reserva = p_reserva_id AND id_clase = p_clase_id
    FOR UPDATE;

    IF NOT FOUND OR v_estado_reserva IS NULL
       OR v_estado_reserva NOT IN ('confirmada', 'presente', 'ausente') THEN
        RAISE EXCEPTION 'El alumno necesita una reserva vigente para esta clase.';
    END IF;

    INSERT INTO public.asistencia AS a
        (id_reserva, asistio, fecha_hora_ingreso, metodo_ingreso, token_qr_usado)
    VALUES
        (p_reserva_id, true, now(), CASE WHEN p_token_qr IS NULL THEN 'MANUAL' ELSE 'QR_DOCENTE' END, p_token_qr)
    ON CONFLICT (id_reserva) DO UPDATE SET
        asistio = EXCLUDED.asistio,
        fecha_hora_ingreso = COALESCE(a.fecha_hora_ingreso, EXCLUDED.fecha_hora_ingreso),
        metodo_ingreso = EXCLUDED.metodo_ingreso,
        token_qr_usado = COALESCE(EXCLUDED.token_qr_usado, a.token_qr_usado);

    SELECT fecha_hora_ingreso INTO v_ingreso
    FROM public.asistencia WHERE id_reserva = p_reserva_id;

    UPDATE public.reserva SET estado_reserva = 'presente'
    WHERE id_reserva = p_reserva_id AND estado_reserva <> 'presente';

    RETURN v_ingreso;
END;
$func$;

REVOKE ALL ON FUNCTION public.registrar_asistencia_docente(integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_asistencia_docente(integer, integer, text) TO authenticated;

-- RPC para corrección posterior de asistencia (RF04: Presente <-> Ausente)
CREATE OR REPLACE FUNCTION public.corregir_asistencia_docente(
    p_clase_id integer,
    p_reserva_id integer,
    p_nuevo_estado text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET TimeZone = 'America/Santiago'
AS $func$
DECLARE
    v_usuario uuid := auth.uid();
    v_es_admin boolean := false;
    v_clase public.clase%ROWTYPE;
    v_estado_actual text;
    v_ingreso timestamptz := NULL;
BEGIN
    IF v_usuario IS NULL THEN
        RAISE EXCEPTION 'Sesión requerida.' USING ERRCODE = '42501';
    END IF;

    IF p_nuevo_estado IS NULL OR p_nuevo_estado NOT IN ('presente', 'ausente') THEN
        RAISE EXCEPTION 'Estado de asistencia inválido (use presente o ausente).';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_usuario AND p.role = 'administrador' AND p.active IS TRUE
    ) INTO v_es_admin;

    SELECT * INTO v_clase
    FROM public.clase
    WHERE id_clase = p_clase_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'La clase no existe.';
    END IF;

    IF NOT v_es_admin AND v_clase.id_profesor IS DISTINCT FROM v_usuario THEN
        RAISE EXCEPTION 'Solo el docente asignado o administración puede corregir asistencia.' USING ERRCODE = '42501';
    END IF;

    IF v_clase.estado_clase = 'cancelada' THEN
        RAISE EXCEPTION 'No se puede modificar asistencia de una clase cancelada.';
    END IF;

    SELECT estado_reserva INTO v_estado_actual
    FROM public.reserva
    WHERE id_reserva = p_reserva_id AND id_clase = p_clase_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reserva no encontrada en esta clase.';
    END IF;

    IF v_estado_actual = 'cancelada' THEN
        RAISE EXCEPTION 'La reserva fue cancelada por el alumno.';
    END IF;

    IF p_nuevo_estado = 'presente' THEN
        INSERT INTO public.asistencia AS a
            (id_reserva, asistio, fecha_hora_ingreso, metodo_ingreso)
        VALUES
            (p_reserva_id, true, now(), 'CORRECCION_DOCENTE')
        ON CONFLICT (id_reserva) DO UPDATE SET
            asistio = true,
            fecha_hora_ingreso = COALESCE(a.fecha_hora_ingreso, now()),
            metodo_ingreso = 'CORRECCION_DOCENTE';

        SELECT fecha_hora_ingreso INTO v_ingreso
        FROM public.asistencia WHERE id_reserva = p_reserva_id;

        UPDATE public.reserva
        SET estado_reserva = 'presente'
        WHERE id_reserva = p_reserva_id;
    ELSE
        UPDATE public.asistencia
        SET asistio = false,
            fecha_hora_ingreso = NULL,
            metodo_ingreso = 'CORRECCION_DOCENTE'
        WHERE id_reserva = p_reserva_id;

        UPDATE public.reserva
        SET estado_reserva = 'ausente'
        WHERE id_reserva = p_reserva_id;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'estado_reserva', p_nuevo_estado,
        'fecha_hora_ingreso', v_ingreso
    );
END;
$func$;

REVOKE ALL ON FUNCTION public.corregir_asistencia_docente(integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.corregir_asistencia_docente(integer, integer, text) TO authenticated;

-- Normalizar clases antiguas ya vencidas y programar pg_cron cada minuto
SELECT public.sincronizar_ciclo_vida_clases();

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $$
DECLARE
    v_job_id bigint;
BEGIN
    SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'capstone-ciclo-vida-clases';
    IF v_job_id IS NOT NULL THEN
        PERFORM cron.unschedule(v_job_id);
    END IF;
END $$;

SELECT cron.schedule(
    'capstone-ciclo-vida-clases',
    '* * * * *',
    'SELECT public.sincronizar_ciclo_vida_clases();'
);

NOTIFY pgrst, 'reload schema';

COMMIT;
