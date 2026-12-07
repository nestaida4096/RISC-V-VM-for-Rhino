# RV64・ISO・UEFI対応 実装計画

この文書は、既存のRV32実装を維持しながら、RV64ゲスト、仮想ストレージ、ISO起動、OpenSBI／UEFIファームウェアへ拡張するための実装順序と受け入れ条件を定義する。

## 設計原則

- 既存のRhino互換ES5コードを壊さない。RV64の64bit演算はBigIntではなく32bitペア表現（上位32bit・下位32bit）で実装する。
- RV32とRV64で共通化するのはVM設定、デバイス契約、ストレージ抽象化、ホストI/O境界とする。CPU・MMU・特権状態はアーキテクチャ別に分離する。
- ゲストに見えるデバイス構成はDTBと一致させる。デバイスを実装せずDTBだけに掲載してはならない。
- OpenSBIとEDK2はゲストが実行するファームウェアバイナリとして扱い、JavaScriptでファームウェア本体を再実装しない。
- ISOファイルをゲストRAMへ丸ごと展開せず、セクタ読み取り可能な仮想CD-ROMとして公開する。
- Stage完了はコードの存在だけで判定せず、受け入れテストの実行結果で判定する。

## Stage 1：共通VM基盤

### 実装範囲
- アーキテクチャ識別子（rv32 / riscv64）
- machine profile
- CPU・RAM・ファームウェア・ストレージ・表示・音声・ネットワークの共通設定モデル
- 設定値の正規化と入力検証
- RV32既存エンジンとの接続アダプターは、既存動作を変えない範囲で段階的に追加する

### 受け入れ条件
- GraalJSホストランナーで設定モデルのテストが通る（コードはRhino互換ES5を維持する）
- 入力オブジェクトを破壊的に変更しない
- 不正なアーキテクチャ、RAM値、ファームウェア設定、起動順序を拒否する
- 共通設定から既存RV32エンジンを生成する接続アダプターを実装する
- 既存RV32 smoke / harnessが回帰しない

## Stage 2：RV64 CPU・MMU

### 実装範囲
- 64bit整数レジスタ・PC・アドレスの表現
- RV64I、M、A、CとZicsr/Zifenceiの必要部分
- M/S特権状態、例外・割り込み、CSR
- Sv39（必要になった時点でSv48）
- RV64 ELF64ローダー、DTBの64bit address/size cells
- RV64 Linux向けブート引き渡し

### 受け入れ条件
- 命令単位の参照テスト（境界値、符号拡張、オーバーフロー、除算例外）
- CSR・trap・privilegeテスト
- Sv39ページテーブル、superpage、権限違反、A/D bitテスト
- RV64 Linuxカーネルを既知のファームウェア構成で起動し、シリアルシェルへ到達する
- RV32既存smoke/harnessを全て再実行する

## Stage 3：仮想ストレージ・ISO

### 実装範囲
- 共通ブロックデバイス契約（セクタサイズ、容量、read/write、read-only）
- ホストファイルをバックエンドとする仮想ディスク
- 読み取り専用CD-ROM
- VirtIO Blockトランスポートとキュー
- ISO9660の読み取り
- El Toritoブートカタログの解析
- 起動順序とメディア交換状態

### 受け入れ条件
- 境界外セクタ、短い読み取り、read-only書き込みを安全に処理する
- ISO9660のPrimary Volume Descriptorとディレクトリを読める
- El Toritoカタログを検証し、ブートエントリーを列挙できる
- ゲストLinuxからVirtIO Blockとして認識される
- ディスク／CD-ROMの読み取りがホストファイルを破壊しない

## Stage 4：OpenSBI・UEFI・起動管理

### ファームウェア構成
- OpenSBIをRISC-V machine-mode firmwareとしてロードする経路
- UEFIモードではOpenSBIの上でRISC-V対応EDK2を実行する経路
- UEFI変数ストアをホスト側永続ストレージへ保存する仕組み
- 仮想CD-ROM／ディスクをUEFIから列挙可能にする
- BootOrder / BootNext等の起動選択
- 直接カーネル起動とUEFIアプリケーション起動を区別する

### 受け入れ条件
1. OpenSBIがRV64 virt machine上で起動し、S-modeへ制御を渡せる。
2. EDK2 RISC-Vが起動し、UEFI ShellまたはBoot Managerが表示される。
3. UEFIから仮想CD-ROMを認識できる。
4. 対応するRISC-V UEFI ISOからEFIアプリケーションを起動できる。
5. UEFI変数がVM再起動後も保持される。
6. 不正なファームウェアイメージ、変数ストア、ISOを安全に拒否する。

### 非目標・互換性上の注意
- x86レガシーBIOS互換は対象外。RISC-VのOpenSBI起動をBIOS相当モードと呼ぶ場合も、実装UIでは「OpenSBI」と明示する。
- すべてのRISC-V ISOの起動を保証しない。ISO側のUEFI対応、EFIバイナリのアーキテクチャ、必要デバイスドライバーに依存する。
- Stage 4の完了は、EDK2の起動表示だけではなく、UEFIからCD-ROMを読んでEFIアプリケーションを起動するところまでを条件とする。

## Stage 5以降

VirtIO GPU、VirtIO Sound、キーボード／マウス、GUI設定画面はStage 4の完了条件に含めない。これらは別のデバイス・ホストI/O層として後続Stageで実装する。

## 現在の実装状況

- 共通VM設定モデル src/vm-config.js を追加し、入力型、CPU／メモリ／ファームウェア／ストレージ／表示／音声／ネットワーク／起動順序を正規化・検証する。
- 設定モデルのsmoke test tests/vm-config-smoke.js を追加。従来版はGraalJSホストランナーで成功済み。今回拡張した入力型・重複起動順序などの追加ケースは、更新後の実行確認が未完了。
- Stage 1は完了。src/vm-config-rv32.js のRV32接続アダプターは実装済み。2026-12-06に tests/vm-config-smoke.js、tests/rv32-smoke.js、tests/vm-config-rv32-adapter-smoke.js がGraalJSで全てPASS。
- Stage 2は実装中。src/rv64-word.js の64bitペア演算、src/rv64.js の初期RV64I命令群について、2026-12-06にGraalJSで tests/rv64-word-smoke.js、tests/rv64-smoke.js がPASS。初期特権機能として M/S/U privilege state、mstatus/sstatus・mtvec/stvec・mepc/sepc・mcause/scause・medeleg 等の一部CSR、CSRRW/CSRRS/CSRRCと即値形式、ECALL trap、medelegによるS-mode委譲、MRET/SRET、未対応命令のillegal-instruction trap、load/storeのアドレス不整列・RAMアクセス例外を追加。tests/rv64-privileged-smoke.jsでCSR命令形式、M/S trap復帰、委譲、load misaligned、未対応CSR、instruction fetch access faultを検証し、2026-12-06にGraalJSでPASS。割り込み配送は初期実装済み。machine/supervisor external/software/timer interruptのpending bitをsetInterrupt()で操作でき、mie/mip・mideleg・mstatusのglobal enable判定、M/S trap、mcause/scauseのinterrupt bit、mtvec/stvecのvectored modeを実装した。tests/rv64-interrupt-smoke.jsを追加し、2026-12-06にGraalJSでPASS。同期例外の全種類、割り込みソースとデバイスの接続、CSR全仕様、TVM/TW/TSR、ページ変換に伴うアクセス例外は未完成。未対応CSRアクセスはillegal-instruction trap、命令fetchのRAMアクセス失敗はinstruction access faultとして処理する初期経路を追加済み。CPUコアのRAMアクセス層は64bit物理アドレスに対応。Sv39 walkerも44bit PPNの抽出、64bit物理アドレスによる高位ページテーブルwalk、物理アドレス合成に対応。tests/rv64-physical-address-smoke.jsとtests/rv64-sv39-64bit-physical-smoke.jsは2026-12-06にGraalJSでPASS。既存tests/rv64-sv39-smoke.jsで発見したsuperpageオフセット二重加算を修正し、同日再実行でSv39・64bit物理アドレス・CPU MMU統合の3テストがPASS。Sv39はsrc/sv39.jsに初期ページテーブルwalkを追加し、SATP Bare/Sv39、3段walk、基本R/W/X/U権限、SUM/MXR、2 MiB/1 GiB superpageのPPN合成と整列検査、A/D bit更新、page fault/access fault分類を初期実装済み。Sv39変換をCPUの命令fetch・load・store経路へ統合し、命令／ロード／ストアPage Faultを対応するtrap causeとmtvalへ反映。M-mode SATP bypass、MPRV/MPP、U/Sページ権限、SUM/MXRをCPUアクセス経路から適用。SFENCE.VMA命令を認識し、rs1/rs2のVA・ASID指定を使った選択的無効化を実装。Sv39のソフトウェアTLBは4KiB/2MiB/1GiBページの変換結果をキャッシュし、ASID分離とglobal mappingを扱う。ヒット時にも現在の特権モード、SUM/MXR、fetch/load/store権限を再評価し、A/D bit更新を行う。SATP CSR書き込みは全TLBエントリーを無効化する。ヒット／ミス／無効化カウンターとエントリー数の診断APIを追加した。TLB統合テスト tests/rv64-mmu-integration-smoke.js は2026-12-06にGraalJSでPASS。ヒット／ミス、権限再評価、VA・ASID・Globalの選択的無効化、SATP変更、命令実行によるSFENCE.VMAを確認済み。tests/rv64-sv39-smoke.jsは2026-12-06にGraalJSでPASSし、3段walk、権限、A/D bit、page fault、Bare mode、2 MiB/1 GiB superpageを確認。1 GiB superpageのPPN合成にあった不具合を修正後に再実行してPASS。CPU統合用tests/rv64-mmu-integration-smoke.jsは2026-12-06にGraalJSでPASS。M拡張（MUL/MULH/MULHSU/MULHU、DIV/DIVU、REM/REMU、およびMULW/DIVW/DIVUW/REMW/REMUW）をsrc/rv64.jsへ追加し、tests/rv64-m-extension-smoke.jsを追加。GraalJSでの実行確認は2026-12-06にPASS。A拡張（LR.W/LR.D、SC.W/SC.D、AMOADD/AMOSWAP/AMOXOR/AMOOR/AMOAND/AMOMIN/AMOMAX/AMOMINU/AMOMAXUのW/D形式）をsrc/rv64.jsへ追加し、予約管理、通常ストアによる予約無効化、アラインメント例外、Sv39 AMOのR/W権限とA/D bit更新を実装。tests/rv64-a-extension-smoke.jsは2026-12-06にGraalJSでPASS。現段階は単一ハート・逐次実行モデルであり、複数ハート間の予約競合・デバイスDMAとのコヒーレンシや並行メモリモデルは対象外。aq/rlは単一ハートの逐次実行で順序が保たれる範囲。RV64Cの圧縮命令デコードをsrc/rv64.jsへ追加。16bit命令フェッチ、2byte単位のPC進行、32bit命令の半word境界配置、RV64C整数命令とcompact load/store・branch/jump・stack操作を実装。tests/rv64-c-extension-smoke.jsは2026-12-06にGraalJSでPASS。C拡張導入後の回帰テスト12件（RV64 word/I/M/A/C/privileged/interrupt/Sv39/MMU、RV32、共通VM設定とadapter）は2026-12-06に全てPASS。MMU統合で発見した命令fetchのアクセス種別誤りを修正し、命令フェッチ時にSv39へfetch権限を要求する。追加監査でmisa・machine identity・mhartidおよびRV64 mstatus/sstatusのSXL/UXL不足を確認し、これらのCSR実装とtests/rv64-platform-csr-smoke.jsを追加。tests/rv64-platform-csr-smoke.jsは2026-12-06にGraalJSでPASSし、MISA・machine identity・mhartid・read-only CSR・SXL/UXLを確認。RV64の物理RAMアドレスについて、RAM baseを64bitペアで指定可能にし、4GiB超の物理アドレス、64bitオフセット、範囲境界を扱うsrc/rv64.jsの基盤を追加。tests/rv64-physical-address-smoke.jsは2026-12-06にGraalJSでPASS。Sv39 walkerのPPN抽出・ページテーブル参照・物理アドレス合成は44bit PPN／最大56bit物理アドレス形式に対応する初期実装とsmoke testを追加済み。ただし、実ゲストによる高位物理RAMの包括的検証は今後必要。
- Stage 2の追加実装として、src/rv64-elf.jsにELF64 little-endian RISC-Vローダーを追加。ET_EXEC／ET_DYN、Program HeaderのPT_LOAD、64bit p_offset/p_vaddr/p_paddr/p_filesz/p_memsz、loadBias、RAM範囲検証、BSSゼロ初期化、実行可能セグメント内のentry検証に対応。テストtests/rv64-elf-smoke.jsを追加した。2026-12-06にユーザー環境のGraalJSでtests/rv64-elf-smoke.jsがPASS。現段階では動的リンケージ、再配置処理、ELF interpreter、セクション処理は対象外。
- Stage 2の追加実装として、src/rv64-fdt.jsにRV64 Linux向けDTB writerを追加。root／socの#address-cellsと#size-cellsを2にし、memory・CLINT・PLIC・UARTのregおよびchosenのlinux,initrd-start/endを64bitセルで出力する。CPU hart IDとinterrupt-controller phandle／interrupt specifierは仕様に合わせた32bitセルとする。既存src/fdt.jsおよびRV32FDTは変更していない。テストtests/rv64-fdt-smoke.jsを追加した。2026-12-06にユーザー環境のGraalJSでtests/rv64-fdt-smoke.jsがPASS。
- ELF64ローダーとRV64 DTB writerをRV64 Linux image assemblyへ接続するsrc/rv64-linux-machine.jsを追加。ELF64 kernel、任意initrd、DTBを64bit物理RAMへ配置し、書き込み前にELF範囲・重複とDTB生成／サイズを検証する。tests/rv64-linux-machine-smoke.jsを追加。2026-12-06にユーザー環境のGraalJSでrv64-elf-smoke.js、rv64-fdt-smoke.js、rv64-linux-machine-smoke.jsが全てPASS。高位物理アドレスへの配置、領域重複検査、検証失敗時にRAMを変更しないことを確認済み。今回RV64 virtデバイス実装を接続し、DTBにも実装済みのUART／CLINT／PLICを掲載する。これはイメージ準備までであり、CPUをS-modeへ遷移させたりOpenSBIを代替したりしない。OpenSBI等のファームウェアhandoffとLinux実起動は未確認。
- RV64仮想プラットフォームの初期デバイス層を追加。src/rv64.jsにMMIOマッピング契約（read/write幅、重複範囲検査、デバイスtick）を実装し、RAMとは別の物理アドレス領域へデバイスを接続可能にした。
- src/rv64-uart16550.jsにNS16550A互換の基本レジスタ（RBR/THR、IER/IIR、LCR/DLAB、MCR、LSR、SCR）とホスト入力投入API pushInput()を実装。送信はVM output／onTransmitへ渡し、受信割り込みをPLIC source 10へ接続する。FIFO・モデム制御・全割り込み条件は未実装。
- src/rv64-clint.jsに単一hart用MSIP、mtime、mtimecmpを実装。RV64の64bitアクセスと32bit halfアクセスをサポートし、MSIPをMSIP cause 3、mtimecmp到達をMTIP cause 7へ接続する。mtimeはホスト実時間ではなく、既定でVMのstepごとに1 tick進む決定的な仮想クロック。
- src/rv64-plic.jsに31ソース・M/S各1コンテキストの基本PLICを実装。priority、pending、enable、threshold、claim/completeとレベル入力を扱い、M外部割り込みcause 11／S外部割り込みcause 9へ接続する。複数hart、全コンテキスト、全仕様のエッジ／レベル挙動は未実装。
- src/rv64-platform.jsで既定のvirt配置（UART 0x10000000、CLINT 0x02000000、PLIC 0x0c000000）を接続。src/rv64-linux-machine.jsもこのプラットフォームを組み込み、DTBのUART／CLINT／PLICノードとMMIOマップのアドレス・サイズを一致させる。VM、platform、DTBのhart ID不一致は拒否し、DTB生成を含む事前検証が完了してからゲストRAMへイメージを書き込む。
- tests/rv64-platform-smoke.jsでMMIO、ゲストCPU命令経由のUART RX/TX、PLIC source claim/complete、CLINT MSIP/MTIP、M/S外部割り込みラインを検証する。tests/rv64-linux-machine-smoke.jsは実装済みデバイスがDTBに掲載されることも確認する。これらの新規テストはGraalJS実行確認待ち。
- OpenSBI実行経路の初期段階として src/rv64-opensbi.js を追加。ELF64 ET_EXECの事前検証、実行可能PT_LOAD内のentry検証、仮想entryから物理entryへの対応付け、予約済みメモリ領域との重複拒否を行う。start()はM-mode、SATP=Bare、a0=mhartid、a1=DTB物理アドレスを設定し、PCをファームウェアentryへ移す。ファームウェア本体はJavaScriptで代替せずRV64VMの命令として実行する。tests/rv64-opensbi-smoke.jsで合成ELFのロード、M-mode初期状態、a0/a1、ファームウェア命令実行、異常入力を検証する。ユーザー環境でのGraalJS実行は未確認。
- OpenSBIと準備済みLinuxイメージの接続APIを追加。RV64OpenSBI.launchLinux()はカーネルPT_LOAD、initrd、DTBの範囲を予約領域としてOpenSBI ELFを事前検証し、重複がなければファームウェアをロードしてM-mode entryを開始する。RV64OpenSBI.run()/step()は同じRV64VM実行ループを使用し、pushInput()はホスト入力をUARTへ渡す。S-modeからのECALLはCPUの既存trap機構でM-mode mtvecへ配送され、SBI処理自体はゲスト上で実行されるファームウェアの責務とし、ホスト側で偽装しない。
- tests/rv64-opensbi-linux-handoff-smoke.jsを追加。合成M-mode firmwareがmepcとmstatus.MPPを設定してMRETし、S-modeカーネルコードがMMIO UARTへ文字を出力する統合経路を検証する。このテストはファームウェア命令実行・S-mode遷移・UART経路を確認するもので、上流OpenSBIバイナリやLinuxカーネルの起動確認ではない。GraalJS実行確認待ち。
- Stage 3～4は未完了。上流OpenSBI実バイナリでの起動、SBI extension呼び出しの実動作、Linux実カーネルの起動、VirtIO Block、ISO解析、EDK2起動、UEFI変数ストアは未確認または未実装。現行RV64 CPUは命令・CSR仕様の部分実装であり、実際のOpenSBIビルドが要求する命令拡張を満たす保証はない。

- Actionsで再現可能なLinux実起動診断を行うため、`tools/build-rv64-linux.sh` を追加。Linux 6.12.1／BusyBox 1.36.1をRV64IMAC／LP64でビルドし、initramfsとGraalJS用Base64 wrapperを生成する。OpenSBI v1.5.1のビルドと合わせて `.github/workflows/rv64-regression.yml` から実行できるようにした。Workflowは `workflow_dispatch` のみで起動し、自動実行・Actionsの起動は行っていない。
- `tests/rv64-linux-real-boot-diagnostic.js` は、カーネル命令列からゼロ初期化ループを検出し、x13／x14の初期値・最終値・進行サンプルを記録する。ActionsではRV64回帰テスト、OpenSBI／Linuxイメージ生成、Linux initramfs到達判定、診断ログとビルド設定のArtifacts保存を一括で行う構成。初回Workflow実行前のため、ビルド・起動の成功は未確認。
- 上流OpenSBI実バイナリ検証の準備として、`tools/build-opensbi-fw-jump.sh` を追加。OpenSBI v1.5.1 generic platformをRV64IMAC／LP64、FW_TEXT_START=0x80000000、FW_JUMP_OFFSET=0x200000でビルドし、FDTは起動時のa1を引き継ぐ設定とする。`tests/rv64-opensbi-upstream-smoke.js` は生成された `dist/opensbi/fw_jump.elf` をGraalJS Java NIO経由で読み込み、ELF64検証・PT_LOAD配置・DTB生成・実ファームウェア実行・S-modeへのハンドオフを検査する。ビルドおよび実バイナリ実行はまだユーザー環境で未確認。実行時に最初に現れる未対応命令／CSRを診断し、実際のトレースに基づいて不足機能を追加する。
- RV64 LinuxのActionsビルドは毎回のフルビルドを避ける構成へ変更。Workflowで `.build-rv64-linux` と `dist/rv64-linux` をキャッシュし、キャッシュ復元後もLinux／BusyBoxのMake依存関係を利用して差分ビルドする。設定・ツールチェーン fingerprint が一致する場合は `.config` 再生成を省略し、initramfsとBase64 wrapperも入力が変わらなければ再利用する。BusyBox取得は公式URLに加えてBuildrootミラーへフォールバックし、固定SHA-256を検証する。キャッシュ未作成・失効時は従来どおり初回フルビルドが必要。Workflowの自動起動設定は追加せず、Actionsの実行も行っていない。
