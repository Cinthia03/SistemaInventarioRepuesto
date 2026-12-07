/*import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface equipos {
  id?: number;
  codigo: string;
  descripcion: string;
  stock: number;
  unidad: string;
  precio: number;
}

@Injectable({
  providedIn: 'root'
})
export class EquiposService {

  private apiUrl = 'http://localhost:3000/equipos';

  constructor(private http: HttpClient) {}

  obtenerTodos(): Observable<equipos[]> {
    return this.http.get<equipos[]>(this.apiUrl);
  }

  generarCodigo(){
    return this.http.get<{codigo:string}>(`${this.apiUrl}/generar-codigo`);
  }

  crear(data: equipos) {
    return this.http.post(this.apiUrl, data);
  }

  actualizar(codigo: string, data: equipos) {
    return this.http.put(`${this.apiUrl}/${codigo}`, data);
  }

  eliminar(id: number) {
    return this.http.delete(`${this.apiUrl}/${id}`);
  }
}*/

import { Injectable, inject } from '@angular/core';
import { from } from 'rxjs';
import { SupabaseService } from './supabase.service';
import { AuditoriaService } from './auditoria.service';


export interface equipos {
  id?: number;
  codigo: string;
  descripcion: string;
  stock: number;
  unidad: string;
  precio: number;
}

@Injectable({
  providedIn: 'root'
})
export class EquiposService {
  /** Cada alta, edición, eliminación o ajuste de stock queda en la bitácora (Actividad reciente). */
  private readonly auditoria = inject(AuditoriaService);
  private readonly MODULO = 'EQUIPOS';

  private describir(x: any): string {
    return [x?.codigo, x?.descripcion].filter(Boolean).join(' · ');
  }

  private async buscar(id: number): Promise<any> {
    const { data } = await this.supabaseService.supabase.from('equipos').select('codigo, descripcion, stock').eq('id', id).maybeSingle();
    return data;
  }


  constructor(
    private supabaseService: SupabaseService
  ) {}

  obtenerTodos() {
    return from(
      this.supabaseService.supabase
        .from('equipos')
        .select('*')
        .order('codigo')
    );
  }

  generarCodigo() {
    return from(
      this.supabaseService.supabase
        .from('equipos')
        .select('codigo')
        .order('codigo', { ascending: false })
        .limit(1)
    );
  }

  crear(data: any) {
    return from(
      this.supabaseService.supabase
        .from('equipos')
        .insert(data)
        .then(r => {
          if (!r.error) this.auditoria.registrar('CREAR', this.MODULO, `Equipo registrado: ${this.describir(data)}`);
          return r;
        })
    );
  }

  actualizar(codigo: string, data: any) {
    return from(
      this.supabaseService.supabase
        .from('equipos')
        .update(data)
        .eq('codigo', codigo)
        .then(r => {
          if (!r.error) this.auditoria.registrar('EDITAR', this.MODULO, `Equipo actualizado: ${this.describir({ codigo, ...data })}`);
          return r;
        })
    );
  }

  eliminar(id: number) {
    return from((async () => {
      const previo = await this.buscar(id);
      const r = await this.supabaseService.supabase.from('equipos').delete().eq('id', id);
      if (!r.error) this.auditoria.registrar('ELIMINAR', this.MODULO, `Equipo eliminado: ${this.describir(previo) || 'id ' + id}`);
      return r;
    })());
  }

  actualizarStock(id: number, nuevoStock: number) {
    return from((async () => {
      const previo = await this.buscar(id);
      const r = await this.supabaseService.supabase.from('equipos').update({ stock: nuevoStock }).eq('id', id);
      if (!r.error) {
        const antes = previo ? Number(previo.stock || 0) : null;
        this.auditoria.registrar('EDITAR', this.MODULO,
          `Stock de ${this.describir(previo) || 'id ' + id}: ${antes ?? '?'} → ${nuevoStock}`);
      }
      return r;
    })());
  }
}