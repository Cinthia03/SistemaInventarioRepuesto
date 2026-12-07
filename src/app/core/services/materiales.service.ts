/*import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface materiales {
  id?: number;
  codigo: string;
  descripcion: string;
  unidad: string;
  precio: number;
  stock: number;
  categoria: string;
}

@Injectable({
  providedIn: 'root'
})
export class MaterialeService {

  private apiUrl = 'http://localhost:3000/materiales';

  constructor(private http: HttpClient) {}

  obtenerTodos(): Observable<materiales[]> {
    return this.http.get<materiales[]>(this.apiUrl);
  }

  obtenerPorId(id: number): Observable<materiales> {
    return this.http.get<materiales>(`${this.apiUrl}/${id}`);
  }

  crear(data: materiales) {
    return this.http.post(this.apiUrl, data);
  }

  actualizar(codigo: string, data: materiales) {
    return this.http.put(`${this.apiUrl}/${codigo}`, data);
  }

  eliminar(id: number) {
    return this.http.delete(`${this.apiUrl}/${id}`);
  }

  generarCodigo(categoria:string){
    return this.http.get<any>(`${this.apiUrl}/generar-codigo/${categoria}`)
  }
}*/

import { Injectable, inject } from '@angular/core';
import { from } from 'rxjs';
import { SupabaseService } from './supabase.service';
import { AuditoriaService } from './auditoria.service';

export interface materiales {
  id?: number;
  codigo: string;
  descripcion: string;
  unidad: string;
  precio: number;
  stock: number;
  categoria: string;
}

@Injectable({
  providedIn: 'root'
})
export class MaterialeService {
  /** Cada alta, edición, eliminación o ajuste de stock queda en la bitácora (Actividad reciente). */
  private readonly auditoria = inject(AuditoriaService);
  private readonly MODULO = 'MATERIALES';

  private describir(x: any): string {
    return [x?.codigo, x?.descripcion].filter(Boolean).join(' · ');
  }

  private async buscar(id: number): Promise<any> {
    const { data } = await this.supabaseService.supabase.from('materiales').select('codigo, descripcion, stock').eq('id', id).maybeSingle();
    return data;
  }


  constructor(
    private supabaseService: SupabaseService
  ) {}

  obtenerTodos() {
    return from(
      this.supabaseService.supabase
        .from('materiales')
        .select('*')
        .order('codigo')
    );
  }

  obtenerPorId(id: number) {
    return from(
      this.supabaseService.supabase
        .from('materiales')
        .select('*')
        .eq('id', id)
        .single()
    );
  }

  generarCodigo(categoria: string) {
    return from(
      this.supabaseService.supabase
        .from('materiales')
        .select('codigo')
        .eq('categoria', categoria)
        .order('codigo', { ascending: false })
        .limit(1)
    );
  }

  crear(data: any) {
    return from(
      this.supabaseService.supabase
        .from('materiales')
        .insert(data)
        .then(r => {
          if (!r.error) this.auditoria.registrar('CREAR', this.MODULO, `Material registrado: ${this.describir(data)}`);
          return r;
        })
    );
  }

  actualizar(codigo: string, data: any) {
    return from(
      this.supabaseService.supabase
        .from('materiales')
        .update(data)
        .eq('codigo', codigo)
        .then(r => {
          if (!r.error) this.auditoria.registrar('EDITAR', this.MODULO, `Material actualizado: ${this.describir({ codigo, ...data })}`);
          return r;
        })
    );
  }

  eliminar(id: number) {
    return from((async () => {
      const previo = await this.buscar(id);
      const r = await this.supabaseService.supabase.from('materiales').delete().eq('id', id);
      if (!r.error) this.auditoria.registrar('ELIMINAR', this.MODULO, `Material eliminado: ${this.describir(previo) || 'id ' + id}`);
      return r;
    })());
  }

  actualizarStock(id: number, nuevoStock: number) {
    return from((async () => {
      const previo = await this.buscar(id);
      const r = await this.supabaseService.supabase.from('materiales').update({ stock: nuevoStock }).eq('id', id);
      if (!r.error) {
        const antes = previo ? Number(previo.stock || 0) : null;
        this.auditoria.registrar('EDITAR', this.MODULO,
          `Stock de ${this.describir(previo) || 'id ' + id}: ${antes ?? '?'} → ${nuevoStock}`);
      }
      return r;
    })());
  }
}