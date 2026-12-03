"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { supabase } from "@/lib/supabase";
import { sincronizarClasesActivas } from "@/lib/clases";
import { crearPaseAlumno } from "@/lib/paseAlumno";
import { QRCodeSVG } from "qrcode.react";
import toast from "react-hot-toast";

export default function MisClasesPage() {
  const [activeTab, setActiveTab] = useState("hoy");
  const [reservas, setReservas] = useState<any[]>([]);
  const [credits, setCredits] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  // Estado para modal de Pase QR del alumno y modal de confirmación de cancelación
  const [selectedReserva, setSelectedReserva] = useState<any | null>(null);
  const [cancelModalData, setCancelModalData] = useState<{ reserva: any; isLateCancel: boolean } | null>(null);

  const fetchMyClasses = async () => {
    if (!supabase) return;
    
    let targetUserId: string | null = null;
    try {
      const { data: { user: authUser } } = await supabase.auth.getUser();
      if (authUser?.id) targetUserId = authUser.id;
    } catch (e) {
      console.error("Error getting auth user:", e);
    }

    if (!targetUserId) {
      setIsLoading(false);
      return;
    }

    await sincronizarClasesActivas(supabase);
    
    const { data: subs } = await supabase
      .from("user_suscripciones")
      .select("creditos_restantes")
      .eq("user_id", targetUserId)
      .eq("estado", "activa")
      .gt("creditos_restantes", 0)
      .or(`fecha_fin.is.null,fecha_fin.gt.${new Date().toISOString()}`);
      
    if (subs) {
       const totalCredits = subs.reduce((sum, sub) => sum + sub.creditos_restantes, 0);
       setCredits(totalCredits);
    }

    // Fetch reservations with class details
    const { data, error } = await supabase
      .from('reserva')
      .select(`
         *,
         clase (
            *,
            profiles:id_profesor (name)
         )
      `)
      .eq("id_usuario", targetUserId)
      .order("fecha_operacion", { ascending: false });
      
    if (!error && data) {
      // filter out invalid and cancelled
      const validData = data.filter(r => r.clase && r.estado_reserva !== "cancelada");
      setReservas(validData);
    }
    setIsLoading(false);
  };

  useEffect(() => {
    fetchMyClasses();
  }, []);

  const handleCancelarReserva = async (reserva: any) => {
    setCancellingId(reserva.id_reserva);
    try {
      if (!supabase) throw new Error("No hay cliente Supabase inicializado");

      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("Tu sesión expiró. Inicia sesión nuevamente.");
      }

      const response = await fetch("/api/reservas/cancelar", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ idReserva: reserva.id_reserva }),
      });

      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.mensaje || "No se pudo cancelar la reserva.");
      }

      if (result.reembolsado) {
        setCredits(prev => prev + 1);
      }

      setReservas(prev => prev.filter(r => r.id_reserva !== reserva.id_reserva));
      setCancelModalData(null);

      toast.success(
        result.reembolsado
          ? "Clase cancelada. Se ha reembolsado 1 crédito a tu cuenta."
          : "Clase cancelada y cupo liberado. Al faltar menos de 2 horas, el crédito no se reembolsa."
      );
    } catch (err: unknown) {
      console.error("Error al cancelar reserva:", err);
      const msg = err instanceof Error ? err.message : "Hubo un error al cancelar la clase. Intenta nuevamente.";
      toast.error(msg);
    } finally {
      setCancellingId(null);
    }
  };

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  
  const esClasePasada = (r: any) =>
    r.clase?.estado_clase === "finalizada" || new Date(r.clase.fecha_hora_fin) < startOfToday;

  const pasadas = reservas.filter(esClasePasada).reverse();
  const hoy = reservas.filter(r => {
    if (esClasePasada(r)) return false;
    const start = new Date(r.clase.fecha_hora_inicio);
    return start >= startOfToday && start <= endOfToday;
  });
  const futuras = reservas.filter(r => !esClasePasada(r) && new Date(r.clase.fecha_hora_inicio) > endOfToday);
  
  let displayedReservas: any[] = [];
  if (activeTab === "pasadas") displayedReservas = pasadas;
  if (activeTab === "hoy") displayedReservas = hoy;
  if (activeTab === "futuras") displayedReservas = futuras;

  return (
    <div className="flex flex-col w-full pb-bottom-nav-safe">

      {/* Main Content */}
      <div className="flex flex-col px-margin-mobile gap-space-lg pt-space-sm">
        
        {/* Tu Ritmo Activo */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="flex flex-col">
            <span className="font-label-caps text-[11px] text-primary font-bold uppercase tracking-wider mb-1">TU RITMO ACTIVO</span>
            <h1 className="font-headline-md text-[24px] text-on-surface font-bold leading-none">{reservas.length} Clases Reservadas</h1>
          </div>
          
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 px-3.5 py-2 bg-surface-container-high rounded-xl border border-primary/20">
              <span className="material-symbols-outlined text-primary text-[18px]">local_activity</span>
              <span className="font-label-md text-label-md text-on-surface font-bold">{credits} créditos</span>
            </div>
          </div>
        </section>

        {/* Tabs - Underline Style */}
        <section className="flex items-center border-b border-surface-container">
          <button 
            onClick={() => setActiveTab("pasadas")}
            className={`flex-1 flex items-center justify-center gap-1.5 pb-3 pt-2 font-label-md text-label-md transition-all border-b-2 ${
              activeTab === "pasadas" ? "border-primary text-primary font-bold" : "border-transparent text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Pasadas <span className="text-[13px]">{pasadas.length}</span>
          </button>
          
          <button 
            onClick={() => setActiveTab("hoy")}
            className={`flex-1 flex items-center justify-center gap-1.5 pb-3 pt-2 font-label-md text-label-md transition-all border-b-2 ${
              activeTab === "hoy" ? "border-primary text-primary font-bold" : "border-transparent text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Hoy <span className="text-[13px]">{hoy.length}</span>
          </button>

          <button 
            onClick={() => setActiveTab("futuras")}
            className={`flex-1 flex items-center justify-center gap-1.5 pb-3 pt-2 font-label-md text-label-md transition-all border-b-2 ${
              activeTab === "futuras" ? "border-primary text-primary font-bold" : "border-transparent text-on-surface-variant hover:text-on-surface"
            }`}
          >
            Futuras <span className="text-[13px]">{futuras.length}</span>
          </button>
        </section>

        {/* Cancelación Consciente Policy */}
        <section className="flex items-start gap-3 bg-surface-container-lowest p-space-md rounded-2xl border border-surface-container shadow-sm">
          <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center text-primary flex-shrink-0 mt-0.5">
            <span className="material-symbols-outlined text-[18px]">rule</span>
          </div>
          <div className="flex flex-col">
            <span className="font-label-md text-label-md text-on-surface font-bold">Cancelación Consciente <span className="text-primary">•</span></span>
            <p className="font-body-sm text-[13px] text-on-surface-variant leading-relaxed mt-1">
              Recuerda: Si cancelas con al menos <strong className="text-on-surface">2 horas de anticipación</strong>, tu crédito se reembolsa automáticamente. Si cancelas con menos de 2 horas de anticipación, se liberará tu cupo pero <strong className="text-on-surface">el crédito no se devolverá</strong>.
            </p>
          </div>
        </section>

        {/* Classes List */}
        <div className="flex flex-col gap-space-md pb-space-xl">
          {isLoading ? (
            <div className="flex justify-center items-center py-12">
              <span className="material-symbols-outlined animate-spin text-primary text-3xl">refresh</span>
            </div>
          ) : displayedReservas.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-8 bg-surface-container-low rounded-2xl border border-surface-container mt-4 text-center">
              <span className="material-symbols-outlined text-secondary text-4xl mb-3">calendar_month</span>
              <h3 className="font-headline-sm text-on-surface">No hay clases en esta sección</h3>
            </div>
          ) : displayedReservas.map((cls) => {
            const startDate = new Date(cls.clase.fecha_hora_inicio);
            const endDate = new Date(cls.clase.fecha_hora_fin);
            const durationMs = endDate.getTime() - startDate.getTime();
            const durationMins = Math.round(durationMs / 60000);
            
            const isToday = startDate.toDateString() === now.toDateString();
            const isPresente = cls.estado_reserva === "presente";
            const isClaseFinalizada = cls.clase?.estado_clase === "finalizada" || endDate.getTime() + 5 * 60_000 <= now.getTime();
            const isAusente = cls.estado_reserva === "ausente" || (!isPresente && isClaseFinalizada);
            
            const days = ["DOMINGO", "LUNES", "MARTES", "MIÉRCOLES", "JUEVES", "VIERNES", "SÁBADO"];
            const months = ["ENE", "FEB", "MAR", "ABR", "MAY", "JUN", "JUL", "AGO", "SEP", "OCT", "NOV", "DIC"];
            const dateStr = isToday ? "HOY" : `${days[startDate.getDay()]} ${startDate.getDate()} ${months[startDate.getMonth()]}`;
            
            let h = startDate.getHours();
            const m = startDate.getMinutes().toString().padStart(2, '0');
            h = h % 12;
            h = h ? h : 12; 
            const timeStr = `${h}:${m}`;
            
            let profName = "Profesor";
            if (cls.clase.profiles) {
               profName = Array.isArray(cls.clase.profiles) ? cls.clase.profiles[0]?.name : cls.clase.profiles.name;
            }

            return (
              <article key={cls.id_reserva} className="flex flex-col bg-surface-container-lowest rounded-2xl border border-surface-container overflow-hidden shadow-md">
                {/* Header info */}
                <div className="flex items-center justify-between p-space-md border-b border-surface-container/50">
                  <div className="flex items-center gap-2">
                    <span className={`font-label-caps text-[11px] font-bold tracking-widest uppercase ${isToday ? 'text-primary' : 'text-on-surface-variant bg-surface-container px-2 py-0.5 rounded-full'}`}>
                      {isToday && <span className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse mr-1.5 align-middle"></span>}
                      {dateStr}
                    </span>
                    <span className="font-headline-sm text-headline-sm text-on-surface">{timeStr} hrs</span>
                    <span className="font-body-sm text-[12px] text-on-surface-variant ml-1">- {durationMins} min</span>
                  </div>

                  {isPresente ? (
                    <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-500 rounded-full font-label-md text-[11px] font-bold border border-emerald-500/20 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                      Presente
                    </span>
                  ) : isAusente ? (
                    <span className="px-2.5 py-1 bg-rose-500/10 text-rose-500 rounded-full font-label-md text-[11px] font-bold border border-rose-500/20 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
                      Ausente
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 bg-surface-container rounded-full font-label-md text-[11px] text-on-surface font-medium border border-surface-container-high">
                      Confirmada
                    </span>
                  )}
                </div>

                {/* Class info */}
                <div className="flex gap-space-md p-space-md">
                  <div className="w-14 h-14 rounded-xl bg-surface-container-high flex-shrink-0 border border-surface-container overflow-hidden flex items-center justify-center text-primary font-bold text-lg">
                    CA
                  </div>
                  <div className="flex flex-col justify-center">
                    <h3 className="font-headline-sm text-[18px] text-on-surface font-bold mb-1 leading-tight">{cls.clase.nombre_clase}</h3>
                    <div className="flex items-center gap-1.5 text-on-surface-variant">
                      <span className="material-symbols-outlined text-[16px]">person</span>
                      <span className="font-body-sm text-[13px]">{profName} <span className="mx-1">•</span> {cls.clase.sala || "Sala Principal"}</span>
                    </div>
                  </div>
                </div>

                {/* Actions */}
                {activeTab !== 'pasadas' && !isClaseFinalizada && (isToday || activeTab === 'futuras') && (
                  <div className="flex gap-2.5 p-space-md pt-0">
                    {isPresente ? (
                      <div className="flex-1 h-14 bg-emerald-500/10 border border-emerald-500/20 rounded-xl font-label-lg font-bold flex items-center justify-center gap-2 text-emerald-500">
                        <span className="material-symbols-outlined text-[20px]">check_circle</span>
                        Asistencia Confirmada
                      </div>
                    ) : (() => {
                      const classStartTime = new Date(cls.clase.fecha_hora_inicio);
                      const hoursDifference = (classStartTime.getTime() - Date.now()) / (1000 * 60 * 60);
                      const hasStarted = hoursDifference <= 0;
                      const withRefund = hoursDifference >= 2;

                      return (
                        <>
                          <button 
                            onClick={() => setSelectedReserva(cls)}
                            className="flex-1 h-14 bg-primary text-on-primary rounded-xl font-label-lg font-bold flex items-center justify-center gap-2 hover:opacity-90 active:scale-95 transition-all shadow-md shadow-primary/20"
                          >
                            <span className="material-symbols-outlined text-[20px]">qr_code_2</span>
                            {isToday ? "Mi Pase QR" : "Ver Pase QR"}
                          </button>

                          <button 
                            onClick={() => {
                              const currentHoursDiff = (classStartTime.getTime() - Date.now()) / (1000 * 60 * 60);
                              if (currentHoursDiff <= 0) {
                                toast.error("La clase ya comenzó, no es posible cancelarla.");
                                return;
                              }
                              setCancelModalData({ reserva: cls, isLateCancel: currentHoursDiff < 2 });
                            }}
                            disabled={cancellingId === cls.id_reserva || hasStarted}
                            title={
                              hasStarted
                                ? "La clase ya comenzó"
                                : withRefund
                                  ? "Cancelar reserva y recuperar crédito"
                                  : "Cancelar reserva (sin devolución de crédito)"
                            }
                            className={`h-14 px-4 rounded-xl font-label-lg font-bold flex items-center justify-center gap-1.5 transition-all ${
                              hasStarted
                                ? "bg-surface-container text-on-surface-variant/40 border border-surface-container cursor-not-allowed"
                                : withRefund
                                  ? "bg-surface-container-high hover:bg-rose-500/10 text-rose-500 dark:text-rose-400 border border-rose-500/20 hover:border-rose-500/40 active:scale-95"
                                  : "bg-amber-500/10 hover:bg-amber-500/20 text-amber-500 border border-amber-500/30 active:scale-95"
                            }`}
                          >
                            {cancellingId === cls.id_reserva ? (
                              <span className="material-symbols-outlined animate-spin text-[18px]">refresh</span>
                            ) : (
                              <span className="material-symbols-outlined text-[18px]">close</span>
                            )}
                            <span>{hasStarted ? "Iniciada" : "Cancelar"}</span>
                          </button>
                        </>
                      );
                    })()}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>

      {/* Modal Confirmación de Cancelación */}
      {cancelModalData && (() => {
        const { reserva: cancelModalReserva, isLateCancel } = cancelModalData;
        const isSubmitting = cancellingId === cancelModalReserva.id_reserva;

        return (
          <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-in fade-in">
            <div className="bg-surface-container-lowest p-6 rounded-3xl max-w-sm w-full shadow-2xl border border-surface-container flex flex-col gap-4">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${
                  isLateCancel ? "bg-amber-500/15 text-amber-500" : "bg-rose-500/15 text-rose-500"
                }`}>
                  <span className="material-symbols-outlined text-[24px]">
                    {isLateCancel ? "warning" : "event_busy"}
                  </span>
                </div>
                <div>
                  <h2 className="font-headline-sm text-lg text-on-surface font-bold">Cancelar reserva</h2>
                  <p className="font-body-sm text-xs text-secondary font-semibold">
                    {cancelModalReserva.clase.nombre_clase}
                  </p>
                </div>
              </div>

              {isLateCancel ? (
                <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs text-on-surface leading-relaxed">
                  <p className="font-bold text-amber-500 mb-1">Faltan menos de 2 horas para la clase</p>
                  <p className="text-on-surface-variant">
                    Si cancelas ahora, la reserva se anulará y <strong className="text-on-surface">se liberará el cupo</strong>, pero <strong className="text-on-surface">NO se te devolverá el crédito</strong> por estar fuera del plazo mínimo.
                  </p>
                </div>
              ) : (
                <p className="font-body-sm text-xs text-on-surface-variant leading-relaxed">
                  Al cancelar con más de 2 horas de anticipación, se liberará tu cupo y <strong className="text-on-surface">se reembolsará 1 crédito</strong> automáticamente a tu cuenta.
                </p>
              )}

              <div className="flex gap-2.5 mt-1">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setCancelModalData(null)}
                  className="flex-1 h-12 rounded-xl bg-surface-container-high text-on-surface font-label-md text-xs font-bold hover:bg-surface-container-highest transition-colors disabled:opacity-50"
                >
                  Volver
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleCancelarReserva(cancelModalReserva)}
                  className={`flex-1 h-12 rounded-xl font-label-md text-xs font-bold flex items-center justify-center gap-1.5 transition-all disabled:opacity-50 ${
                    isLateCancel
                      ? "bg-amber-500 text-black hover:opacity-90"
                      : "bg-rose-600 text-white hover:opacity-90"
                  }`}
                >
                  {isSubmitting ? (
                    <span className="material-symbols-outlined animate-spin text-[18px]">refresh</span>
                  ) : null}
                  <span>{isLateCancel ? "Cancelar sin reembolso" : "Confirmar cancelación"}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal Pase de Entrada QR (El alumno muestra su código al profesor) */}
      {selectedReserva && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-in fade-in">
          <div className="bg-surface-container-lowest p-6 rounded-3xl max-w-sm w-full text-center shadow-2xl border border-surface-container flex flex-col items-center">
            
            <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-primary mb-2">
              <span className="material-symbols-outlined text-[26px]">qr_code_2</span>
            </div>

            <h2 className="font-headline-sm text-xl text-on-surface font-bold">Pase de Ingreso</h2>
            <p className="font-body-sm text-xs text-secondary mt-0.5 mb-1 font-semibold">
              {selectedReserva.clase.nombre_clase}
            </p>
            <p className="font-body-sm text-xs text-on-surface-variant mb-4">
              Muestra este código al profesor para que registre tu asistencia a la sala.
            </p>

            <div className="p-4 bg-white rounded-2xl border border-surface-container shadow-md flex justify-center items-center">
              <QRCodeSVG 
                value={crearPaseAlumno(selectedReserva.id_reserva, selectedReserva.clase.id_clase)}
                size={210} 
                level="H" 
                includeMargin={true} 
              />
            </div>

            <div className="mt-3 text-[11px] text-on-surface-variant font-mono bg-surface-container-high/40 px-3 py-1 rounded-full">
              Reserva #{selectedReserva.id_reserva} • {selectedReserva.clase.sala || "Sala Principal"}
            </div>

            <button
              onClick={() => setSelectedReserva(null)}
              className="mt-5 w-full py-3.5 bg-surface-container-high text-on-surface font-label-lg font-bold rounded-xl hover:bg-surface-container-highest active:scale-95 transition-all text-sm"
            >
              Cerrar Pase
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
