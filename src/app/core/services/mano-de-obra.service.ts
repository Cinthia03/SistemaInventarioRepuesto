/*import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface ManoObra {
  id?: number;
  codigo: string;
  descripcion: string;
  unidad: string;
  precio: number;
}

@Injectable({
  providedIn: 'root'
})
export class ManoDeObraService {

  private apiUrl = 'http://localhost:3000/mano-obra';

  constructor(private http: HttpClient) {}

  obtenerTodos(): Observable<ManoObra[]> {
    return this.http.get<ManoObra[]>(this.apiUrl);
  }

  generarCodigo(){
    return this.http.get<{codigo:string}>(`${this.apiUrl}/generar-codigo`);
  }

  crear(data: ManoObra) {
    return this.http.post(this.apiUrl, data);
  }

  actualizar(codigo: string, data: ManoObra) {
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

export interface ManoObra {
  id?: number;
  codigo: string;
  descripcion: string;
  unidad: string;
  precio: number;
}

@Injectable({
  providedIn: 'root'
})
export class ManoDeObraService {
  /** Cada alta, edición, eliminación o ajuste de stock queda en la bitácora (Actividad reciente). */
  private readonly auditoria = inject(AuditoriaService);
  private readonly MODULO = 'MANO_OBRA';

  private describir(x: any): string {
    return [x?.codigo, x?.descripcion].filter(Boolean).join(' · ');
  }

  private async buscar(id: number): Promise<any> {
    const { data } = await this.supabaseService.supabase.from('mano_obra').select('codigo, descripcion, stock').eq('id', id).maybeSingle();
    return data;
  }


  constructor(
    private supabaseService: SupabaseService
  ) {}

  obtenerTodos() {
    return from(
      this.supabaseService.supabase
        .from('mano_obra')
        .select('*')
        .order('codigo')
    );
  }

  generarCodigo() {
    return from(
      this.supabaseService.supabase
        .from('mano_obra')
        .select('codigo')
        .order('codigo', { ascending: false })
        .limit(1)
    );
  }

  crear(data: any) {
    return from(
      this.supabaseService.supabase
        .from('mano_obra')
        .insert(data)
        .then(r => {
          if (!r.error) this.auditoria.registrar('CREAR', this.MODULO, `Mano de obra registrado: ${this.describir(data)}`);
          return r;
        })
    );
  }

  actualizar(codigo: string, data: any) {
    return from(
      this.supabaseService.supabase
        .from('mano_obra')
        .update(data)
        .eq('codigo', codigo)
        .then(r => {
          if (!r.error) this.auditoria.registrar('EDITAR', this.MODULO, `Mano de obra actualizado: ${this.describir({ codigo, ...data })}`);
          return r;
        })
    );
  }

  eliminar(id: number) {
    return from((async () => {
      const previo = await this.buscar(id);
      const r = await this.supabaseService.supabase.from('mano_obra').delete().eq('id', id);
      if (!r.error) this.auditoria.registrar('ELIMINAR', this.MODULO, `Mano de obra eliminado: ${this.describir(previo) || 'id ' + id}`);
      return r;
    })());
  }
}