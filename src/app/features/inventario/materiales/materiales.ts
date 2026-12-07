import { Component, ViewChild, AfterViewInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatButtonModule } from '@angular/material/button';
import { MatTableDataSource, MatTableModule } from '@angular/material/table';
import { MatPaginator, MatPaginatorModule } from '@angular/material/paginator';
import { MatSort, MatSortModule } from '@angular/material/sort';
import { MaterialeService, materiales } from '../../../core/services/materiales.service';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';

@Component({
  selector: 'app-materiales',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatCardModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    MatButtonModule,
    MatTableModule,
    MatPaginatorModule,  
    MatSortModule,
    MatSnackBarModule
  ],
  templateUrl: './materiales.html',
  styleUrls: ['../catalogo-base.css'],
})
export class Materiales implements AfterViewInit {
  materialForm!: FormGroup;
  displayedColumns = ['codigo','descripcion','unidad','precio','stock','acciones'];
  dataSource = new MatTableDataSource<materiales>();
  materiales: materiales[] = [];
  materialesFiltrados: materiales[] = [];
  categoriaActual = "TODOS";
  filtroTexto = "";
  modoEdicion = false;
  /** Formulario desplegable: oculto al entrar; se abre al hacer clic en su cabecera o al editar. */
  formAbierto = false;

  alternarForm() {
    if (this.formAbierto && this.modoEdicion) this.nuevoRegistro();   // cerrar cancela la edición
    this.formAbierto = !this.formAbierto;
  }
  codigoEditar: string | null = null;
  codigoScroll: string | null = null;

  @ViewChild(MatPaginator) paginator!: MatPaginator;
  @ViewChild(MatSort) sort!: MatSort;

  constructor(
    private service: MaterialeService,
    private fb: FormBuilder,
    private snackBar: MatSnackBar
  ){
    this.materialForm = this.fb.group({
      codigo: [{ value: '', disabled: true }],
      descripcion: ['', Validators.required],
      unidad: ['', Validators.required],
      precio: [0, Validators.required],
      stock: [0, Validators.required],
      categoria: ['', Validators.required]
    });
      this.dataSource.sortingDataAccessor = (item: any, property) => {
      if(property === 'codigo'){
        return Number(item.codigo.replace('.', ''));
      }
      return item[property];
    };
  }
  

  ngAfterViewInit(){
    this.dataSource.paginator = this.paginator;
    this.dataSource.sort = this.sort;
    this.cargarMateriales();
  }

  cargarMateriales() {
    this.service.obtenerTodos().subscribe({
      next: ({ data, error }) => {
        if (error) {
          console.error(error);
          return;
        }
        const materiales = data || [];
        this.materiales = materiales;
        this.materialesFiltrados = [...materiales];
        this.actualizarTabla();
      },
      error: (err: any) => {
        console.error(err);
      }
    });
  }

  generarCodigo(categoria: string) {
    this.service.generarCodigo(categoria).subscribe({
      next: ({ data, error }) => {
        if (error) {
          console.error(error);
          return;
        }
        let codigo = '';
        if (categoria === 'AGREGADOS') {
          codigo = '1.001';
        } else if (categoria === 'CEMENTOS') {
          codigo = '2.001';
        } else if (categoria === 'HIERROS') {
          codigo = '3.001';
        }

        if (data && data.length > 0) {
          const ultimo = data[0].codigo;
          const prefijo = ultimo.split('.')[0];
          const numero =
            parseInt(ultimo.split('.')[1]) + 1;
          codigo =
            `${prefijo}.${numero.toString().padStart(3, '0')}`;
        }
        this.materialForm.patchValue({
          codigo
        });
      },
      error: (err: any) => {
        console.error(err);
      }
    });
  }
  
  aplicarFiltro(event: Event){
    const valor = (event.target as HTMLInputElement).value;
    this.filtroTexto = valor.toLowerCase();
    this.filtrar();
  }

  filtrarCategoria(categoria:string){
    this.categoriaActual = categoria;
    this.filtrar();
  }

  filtrar(){
    this.materialesFiltrados = this.materiales.filter(m => {
      const codigo = (m.codigo ?? '').toLowerCase();
      const descripcion = (m.descripcion ?? '').toLowerCase();
      const categoria = (m.categoria ?? '').toLowerCase();

      const coincideTexto =
        m.codigo.toLowerCase().includes(this.filtroTexto) ||
        m.descripcion.toLowerCase().includes(this.filtroTexto);
      
      const coincideCategoria =
        this.categoriaActual === "TODOS" ||
        m.categoria?.toLowerCase() === this.categoriaActual.toLowerCase();
      
      return coincideTexto && coincideCategoria;
    });
    this.actualizarTabla();
  }

  actualizarTabla(){
   this.dataSource.data = this.materialesFiltrados;
    if(this.paginator){
      this.dataSource.paginator = this.paginator;
    }
  }

  guardarMaterial(){
    const material = this.materialForm.getRawValue();
      if(this.modoEdicion){
        this.service.actualizar(this.codigoEditar!, material).subscribe(()=>{
          const index = this.materiales.findIndex(m => m.codigo === this.codigoEditar);
          if(index !== -1){
            this.materiales[index] = {
              ...this.materiales[index],
              ...material
            };
          }
            this.filtrar();
            this.snackBar.open(
              "✏️ Material actualizado correctamente",
              "Cerrar",
              {
                duration: 3000,
                horizontalPosition: "center",
                verticalPosition: "top"
              }
            );
            this.materialForm.reset();
            this.modoEdicion = false;
            setTimeout(()=>{
              this.scrollToMaterial(this.codigoScroll!);
            },200);
            this.codigoEditar = null;
          });
      }else{
        this.service.crear(material).subscribe(()=>{
          this.snackBar.open(
            "✅ Material registrado correctamente",
            "Cerrar",
            {
              duration: 3000,
              horizontalPosition: "center",
              verticalPosition: "top"
            }
          );
          this.materialForm.reset();
          this.materialForm.patchValue({
            codigo: ''
          });
          this.cargarMateriales();
        });
      }
  }

  nuevoRegistro(){
    this.materialForm.reset();
    this.modoEdicion = false;
    this.codigoEditar = null;
    const categoria = this.materialForm.get('categoria')?.value;
      if(categoria){
        this.generarCodigo(categoria);
      }
    this.cargarMateriales();
  }

  editar(material: materiales){
    this.formAbierto = true;
    setTimeout(() => document.querySelector('.form-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    this.codigoScroll = material.codigo;
    this.modoEdicion = true;
    this.codigoEditar = material.codigo;
    this.materialForm.patchValue({
      codigo: material.codigo,
      descripcion: material.descripcion,
      unidad: material.unidad,
      precio: material.precio,
      stock: material.stock,
      categoria: material.categoria
    });
  }

  scrollToMaterial(codigo: string){
    const fila = document.querySelector(`[data-codigo="${codigo}"]`);
    if(fila){
      fila.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
      fila.classList.add("fila-destacada");
      setTimeout(()=>{
        fila.classList.remove("fila-destacada");
      },2000);
    }
  }

  eliminar(id: number){
    this.service.eliminar(id).subscribe(()=>{
      this.materiales = this.materiales.filter(m => m.id !== id);
      this.filtrar();
      this.snackBar.open(
        "🗑️ Material eliminado",
        "Cerrar",
        {
          duration:3000,
          horizontalPosition:"center",
          verticalPosition:"top"
        }
      );
    })
  }

  getSelectValue(event: Event): string {
    return (event.target as HTMLSelectElement).value;
  }

}
