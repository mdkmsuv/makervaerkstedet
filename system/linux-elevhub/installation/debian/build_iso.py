#!/usr/bin/env python3
"""Build a public Debian13 netinstall ISO; NEVER boot/install it.

The existing installer/disk guard is reused. Package installation is deferred
until an operator boots the image and explicitly confirms wiping the target.
Debian mirror access is required. No school identities/credentials are embedded.
"""
import argparse,ast,gzip,hashlib,io,json,os,re,shutil,subprocess,tarfile,tempfile,sys
from pathlib import Path
import importlib.util
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from installation.debian.hardware_packages import hardware_packages
sys.path.insert(0,str(Path(__file__).resolve().parents[4]))
from repository import source_path
_payload_spec=importlib.util.spec_from_file_location('_mkv_iso_payload',Path(__file__).with_name('install_payload.py'))
_payload_module=importlib.util.module_from_spec(_payload_spec)
_payload_spec.loader.exec_module(_payload_module)
validate_packages,strict_json=_payload_module.validate_packages,_payload_module.strict_json

BASE_SHA="a7ef94ac2fb9a7fec454552abd629b7cc9d5155c886165a45649f5ce6167e355"
KEY_SHA="5b9ee5f0ca01ff2d52c311e99f71b6eefd69ed8d9149ef7cef5d80cf89a27f1f"
# The verifier is shared by source builds and the standalone installer payload.
_release_path = Path(__file__).resolve().with_name("simple_release.py")
if not _release_path.is_file():
    _source = Path(__file__).resolve()
    if tuple(parent.name for parent in _source.parents[:3]) != ("debian", "installation", "linux-elevhub"):
        raise FileNotFoundError("shared_release_verifier_required")
    _release_path = _source.parents[3] / "app/simple_release.py"
_release_spec = importlib.util.spec_from_file_location("_mkv_simple_release", _release_path)
_release_module = importlib.util.module_from_spec(_release_spec)
_release_spec.loader.exec_module(_release_module)
PACKAGES = {package: architecture for package, architecture in _release_module.DEBIAN_COMPONENTS.values()}
# nftables and squid-openssl carry the teacher rules on an enrolled computer.
EXTRA_DEBIAN=("nftables","squid-openssl","openssh-client","openssh-server","libnss3-tools","ca-certificates","console-setup","keyboard-configuration")

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()

def verify_repository_signatures(repo):
    # Ignore the user's GnuPG home/keyrings; trust only the pinned public key.
    with tempfile.TemporaryDirectory(prefix='mkv-iso-verify-') as temporary:
        common=['gpg','--no-options','--homedir',temporary,'--batch','--no-default-keyring',
                '--keyring',str((repo/'makervaerkstedet.gpg').resolve()),'--no-auto-key-retrieve']
        for arguments in (['--verify',str(repo/'Release.gpg'),str(repo/'Release')],
                          ['--output','-','--decrypt',str(repo/'InRelease')]):
            result=subprocess.run([*common,*arguments],capture_output=True)
            if result.returncode:raise ValueError('repository_signature_invalid')
            if arguments[0]=='--output':
                release=(repo/'Release').read_bytes()
                # The Windows signer can include one terminal framing LF.
                # Detached verification above still authenticates exact bytes.
                if result.stdout not in (release,release+b'\n'):raise ValueError('signed_release_content_mismatch')


def validated_repository(repo,receipt,receipt_sha,release_set='base'):
    if sha(receipt)!=receipt_sha:raise ValueError("release_gate_receipt_hash_mismatch")
    gate=strict_json(receipt.read_text())
    modern=release_set=='base'
    if release_set not in ('base','legacy') or type(gate) is not dict or type(gate.get('schema')) is not int or gate['schema']!=(2 if modern else 1) or (modern and gate.get('release_set')!='base') or (not modern and 'release_set' in gate) or gate.get('target')!='debian13-amd64-empty-status' or gate.get('all_packages_simulated') is not True or gate.get('actual_install') is not False or type(gate.get('packages')) is not dict:raise ValueError('release_package_simulation_required')
    if modern:
        fields={'schema','release_set','target','all_packages_simulated','actual_install','packages',
                'isolated_paths','apt_config_sha256','debian_keyring_sha256'}
        if set(gate)!=fields or type(gate['isolated_paths']) is not int or gate['isolated_paths']<1:raise ValueError('invalid_native_install_gate')
        for field in ('apt_config_sha256','debian_keyring_sha256'):
            if not isinstance(gate[field],str) or not re.fullmatch('[0-9a-f]{64}',gate[field]):raise ValueError('invalid_native_install_gate')
    identities=[]
    for name,item in gate['packages'].items():
        if type(item) is not dict or set(item)!={'file','version','architecture','sha256'}:raise ValueError('invalid_gate_package')
        if not isinstance(item['sha256'],str) or not re.fullmatch('[0-9a-f]{64}',item['sha256']):raise ValueError('invalid_gate_package_hash')
        identities.append(dict(package=name,version=item['version'],architecture=item['architecture']))
    expected=validate_packages(identities,release_set)
    if sha(repo/"makervaerkstedet.gpg")!=KEY_SHA:raise ValueError("wrong_repository_public_key")
    for name in ('makervaerkstedet.gpg','Release','InRelease','Release.gpg','Packages','Packages.gz'):
        if not (repo/name).is_file() or (repo/name).is_symlink():raise ValueError('regular_public_repository_files_required')
    verify_repository_signatures(repo)
    release=(repo/"Release").read_text()
    if re.search(r"^Valid-Until:",release,re.M):raise ValueError("own_repository_must_not_expire")
    hashes={name:(h,int(size)) for h,size,name in re.findall(r"^ ([0-9a-f]{64}) +([0-9]+) +(\S+)$",release,re.M)}
    for name in ("Packages","Packages.gz"):
        if name not in hashes or (sha(repo/name),(repo/name).stat().st_size)!=hashes[name]:raise ValueError("repository_index_hash_mismatch")
    index=(repo/"Packages").read_text()
    if gzip.decompress((repo/"Packages.gz").read_bytes())!=index.encode():raise ValueError("compressed_index_mismatch")
    found={};artifacts=[]
    for block in index.strip().split("\n\n"):
        values=dict(line.split(": ",1) for line in block.splitlines() if ": " in line and not line.startswith(" "))
        name=values.get("Package")
        if name not in expected:raise ValueError("unexpected_package_in_iso_repository")
        target=gate["packages"][name]
        filename="pool/"+target["file"]
        if values.get("Version")!=target["version"] or values.get("Architecture")!=expected[name] or target["architecture"]!=expected[name] or values.get("SHA256")!=target["sha256"] or values.get("Filename")!=filename:raise ValueError("package_gate_repository_mismatch")
        if name in found:raise ValueError("ambiguous_iso_package_version")
        if not re.fullmatch(r"pool/[a-z0-9+_.~:-]+\.deb",filename):raise ValueError("unsafe_package_filename")
        path=repo/filename
        if path.is_symlink() or sha(path)!=target["sha256"] or path.stat().st_size!=int(values["Size"]):raise ValueError("package_bytes_mismatch")
        found[name]=dict(package=name,version=target["version"],architecture=target["architecture"])
        artifacts.append(filename)
    if set(found)!=set(expected):raise ValueError("missing_iso_package")
    files=["InRelease","Release","Release.gpg","Packages","Packages.gz","makervaerkstedet.gpg",*artifacts]
    # Include native Acquire-By-Hash indices, never arbitrary repository extras.
    for path in sorted((repo/"by-hash/SHA256").glob("*")):
        if not re.fullmatch("[0-9a-f]{64}",path.name) or path.is_symlink() or sha(path)!=path.name:raise ValueError("invalid_by_hash_object")
        files.append(path.relative_to(repo).as_posix())
    for name in files:
        path=repo/name
        if not path.is_file() or path.is_symlink():raise ValueError("regular_public_repository_files_required")
    return list(found.values()),files

def pure_validator(source):
    text=source.read_text();tree=ast.parse(text);parts=["import ipaddress,re\n"]
    for node in tree.body:
        if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id in {"NAME","TOKEN","THEMES"} for t in node.targets):parts.append(ast.get_source_segment(text,node)+"\n")
        elif isinstance(node,ast.FunctionDef) and node.name=="validate_profile":parts.append(ast.get_source_segment(text,node)+"\n")
    if len(parts)!=5:raise ValueError("existing_profile_validator_shape_changed")
    return "\n".join(parts)

def preseed(source,payload_sha,debian_packages):
    text=source.read_text()
    # Preserve the existing Debian locale/network/grub setup. Replace the old
    # drift-account/SSH-key deployment and fail-unsafe fixed disk default.
    start=text.index("### SSH er klar")
    finish=text.index("### Afslut:",start)
    late=("### Generic signed-payload install, only AFTER disk confirmation\n"
      "d-i preseed/late_command string \\\n"
      "    echo '"+payload_sha+"  /cdrom/elevhub/payload.tar.gz' | sha256sum -c - && \\\n"
      "    mkdir -p /target/opt/makervaerkstedet-install && \\\n"
      "    tar -xzf /cdrom/elevhub/payload.tar.gz -C /target/opt/makervaerkstedet-install && \\\n"
      # grub-installer has already built the installed disk's first grub.cfg.
      # Keep the menu available to IT during a short, invisible timeout.
      "    mkdir -p /target/etc/default/grub.d && \\\n"
      "    { echo GRUB_TIMEOUT_STYLE=hidden && echo GRUB_TIMEOUT=3; } > /target/etc/default/grub.d/90-makervaerkstedet.cfg && \\\n"
      "    in-target update-grub && \\\n"
      # Debian runs 07preseed before its normal CD source cleanup. Reuse that
      # cleanup now so the payload's strict apt update sees usable sources.
      "    /usr/lib/finish-install.d/10apt-cdrom-setup && \\\n"
      "    in-target python3 -B /opt/makervaerkstedet-install/apt-firstboot.py --payload /opt/makervaerkstedet-install --apply\n\n")
    text=text[:start]+late+text[finish:]
    # Older templates only ask the installer to load detected firmware.
    # Keep the component available to pkgsel even on a VM with no detected DSP.
    lines=["d-i apt-setup/non-free-firmware boolean true"]
    replacements={"d-i passwd/user-fullname":"d-i passwd/user-fullname string Elev","d-i passwd/username":"d-i passwd/username string elev","d-i partman-auto/disk":"d-i partman-auto/disk string /dev/elevhub-unselected","tasksel tasksel/first":"tasksel tasksel/first multiselect","d-i pkgsel/include":"d-i pkgsel/include string "+" ".join(debian_packages),"d-i pkgsel/upgrade":"d-i pkgsel/upgrade select none"}
    for line in text.splitlines():
        if line.startswith(("#", "d-i apt-setup/non-free-firmware ")):continue
        for key,value in replacements.items():
            if line.startswith(key+" "):line=value;break
        lines.append(line.replace("@@NAVN@@","makervaerksted"))
    result="\n".join(lines)+"\n"
    if "@@" in result or "NOPASSWD: ALL" in result or "authorized_keys" in result:raise ValueError("generic_preseed_contains_identity")
    return "# Generic clean install; selected disk is erased ONLY after diskguard confirmation.\n"+result

def verify_recipe(packages,repo,gate,report):
    sys.path.insert(0,str(Path(__file__).parents[2]/"packaging"))
    from apt_sandbox import isolated_config,prove_isolation
    with tempfile.TemporaryDirectory(prefix="mkv-iso-recipe-",dir="/tmp") as temporary:
        root=Path(temporary);root.chmod(0o755)
        trust=root/"debian.gpg";shutil.copyfile("/usr/share/keyrings/debian-archive-keyring.gpg",trust)
        source=root/"debian.sources"
        source.write_text("Types: deb\nURIs: https://deb.debian.org/debian\nSuites: trixie trixie-updates\nComponents: main non-free-firmware\nArchitectures: amd64\nSigned-By: "+str(trust)+"\n\nTypes: deb\nURIs: https://security.debian.org/debian-security\nSuites: trixie-security\nComponents: main non-free-firmware\nArchitectures: amd64\nSigned-By: "+str(trust)+"\n")
        config=isolated_config(root,source,trust)
        env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","LC_ALL":"C","HOME":str(root),"APT_CONFIG":str(config)}
        options=["-o","Acquire::Check-Valid-Until=true","-o","Acquire::Check-Date=true","-o","Acquire::https::Verify-Peer=true","-o","Acquire::https::Verify-Host=true","-o","Acquire::AllowInsecureRepositories=false","-o","APT::Get::AllowUnauthenticated=false","-o","APT::Update::Error-Mode=any"]
        dump=subprocess.check_output(["apt-config",*options,"dump"],text=True,env=env)
        paths=prove_isolation(dump,root);(report/"recipe-apt-config.txt").write_text(dump)
        archives=[]
        for entry in gate["packages"].values():
            target=root/entry["file"];shutil.copyfile(repo/"pool"/entry["file"],target);archives.append(str(target))
        for mode,argv in (("update",["update"]),("simulate",["install","--simulate","--no-install-recommends",*archives,*packages])):
            command=["/usr/bin/apt-get",*options,*argv]
            result=subprocess.run(command,cwd=root,env=env,capture_output=True,text=True,timeout=240)
            (report/("recipe-"+mode+".log")).write_text(result.stdout+result.stderr)
            if result.returncode:raise ValueError("iso_recipe_dependency_gate_failed:"+mode)
        (report/"recipe-gate.json").write_text(json.dumps({"packages":packages,"program_packages":gate["packages"],"target":"debian13-empty-status","isolated_paths":len(paths),"simulated":True,"installed":False},indent=2)+"\n")


def recipe_dependencies(dependencies,release_set,hardware=None):
    if hardware is None:
        hardware = strict_json(Path(__file__).with_name("hardware-packages.json").read_text())
    if release_set=='base':
        custom=set(re.findall(r'\bmakervaerkstedet-[a-z0-9+.-]+',dependencies))
        if custom-set(_payload_module.BASE_PACKAGES):raise ValueError('optional_app_in_base_recipe')
    return sorted(set([dependency.strip().split(' ')[0] for dependency in dependencies.split(',')
                       if dependency.strip() and not dependency.strip().startswith('makervaerkstedet-')]+list(EXTRA_DEBIAN)+hardware_packages(hardware)))

def build(args):
    if sha(args.base_iso)!=BASE_SHA:raise ValueError("unverified_base_iso")
    if args.output.exists() or args.output.with_suffix(".iso.part").exists():raise ValueError("iso_output_exists")
    packages,repo_files=validated_repository(args.repo,args.release_receipt,args.release_receipt_sha256,args.release_set)
    args.evidence_dir.mkdir(parents=True,exist_ok=True)
    source=args.source_root;installation=source_path("linux-elevhub/installation",source);here=Path(__file__).parent
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="mkv-iso-",dir="/tmp") as temporary:
        root=Path(temporary);payload=root/"payload";payload.mkdir();extra=root/"extra";extra.mkdir()
        provenance={}
        def copy(src,dst):
            if src.is_symlink() or not src.is_file():raise ValueError("explicit_regular_source_required")
            dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst)
            if src.suffix in {".sh",".templates"}:dst.write_bytes(dst.read_bytes().replace(b"\r\n",b"\n"))
            dst.chmod(0o644);provenance[str(src.relative_to(source)) if src.is_relative_to(source) else src.name]=sha(src)
        for name in repo_files:copy(args.repo/name,payload/"apt"/name)
        copy(args.repo/"makervaerkstedet.gpg",payload/"trust/makervaerkstedet.gpg")
        copy(source_path("app/simple_release.py",source),payload/"simple_release.py")
        copy(here/"install_payload.py",payload/"apt-firstboot.py")
        copy(here/"bootstrap_existing.py",payload/"bootstrap_existing.py")
        copy(source_path("linux-elevhub/packaging/apt_sandbox.py",source),payload/"apt_sandbox.py")
        copy(here/"enroll_device.py",payload/"enrollment/enroll_device.py")
        # Use the same key-only SSH policy as the existing managed machines.
        # Enrollment binds the accepted key to the school server's address.
        from jinja2 import Environment, StrictUndefined
        ssh_template = source_path("linux-elevhub/ansible/roles/grundsystem/templates/sshd-elevhub.conf.j2", source)
        ssh_policy = Environment(undefined=StrictUndefined).from_string(ssh_template.read_text()).render(
            grundsystem_driftskonto="elevhub", grundsystem_admin_kilder=[])
        (payload/"enrollment/sshd.conf").write_text(
            ssh_policy + "\nAuthorizedKeysFile /etc/ssh/makervaerkstedet-admin.pub\n")
        provenance["linux-elevhub/ansible/roles/grundsystem/templates/sshd-elevhub.conf.j2"] = sha(ssh_template)
        copy(here/"makervaerkstedet-enroll.service",payload/"enrollment/makervaerkstedet-enroll.service")
        copy(installation/"onboarding.py",payload/"enrollment/onboarding.py")
        copy(installation/"onboarding.py",extra/"onboarding.py")
        (payload/"enrollment/profile_validation.py").write_text(pure_validator(installation/"firstboot.py"))
        provenance["linux-elevhub/installation/firstboot.py"]=sha(installation/"firstboot.py")
        lock={"schema":2 if args.release_set=='base' else 1,"packages":packages,"files":{p.relative_to(payload).as_posix():sha(p) for p in sorted(payload.rglob("*")) if p.is_file()}}
        if args.release_set=='base':lock['release_set']='base'
        (payload/"install-lock.json").write_text(json.dumps(lock,indent=2)+"\n")
        # Exercise the actual inert entrypoint; --apply is NEVER called here.
        checked=subprocess.run(["python3","-B",str(payload/"apt-firstboot.py"),"--payload",str(payload)],check=True,capture_output=True,text=True)
        (args.evidence_dir/"payload-check.json").write_text(checked.stdout)
        with tarfile.open(extra/"payload.tar.gz","w:gz") as archive:
            for path in sorted(payload.rglob("*")):archive.add(path,arcname=path.relative_to(payload).as_posix(),recursive=False)
        payload_sha=sha(extra/"payload.tar.gz")
        for name in ("partman-disk-guard.sh","select-install-disk.sh","disk-selection.templates"):copy(installation/name,extra/name)
        for name in ("partman-disk-guard.sh","select-install-disk.sh"):
            subprocess.run(["/bin/sh","-n",str(extra/name)],check=True)
        core=next(p for p in packages if p["package"]=="makervaerkstedet-elev")
        gate=json.loads(args.release_receipt.read_text());corefile=args.repo/"pool"/gate["packages"][core["package"]]["file"]
        deps=subprocess.check_output(["dpkg-deb","--field",str(corefile),"Depends"],text=True)
        hardware_bytes=(installation/"debian/hardware-packages.json").read_bytes()
        provenance["linux-elevhub/installation/debian/hardware-packages.json"]=hashlib.sha256(hardware_bytes).hexdigest()
        hardware=strict_json(hardware_bytes)
        debian_packages=recipe_dependencies(deps,args.release_set,hardware)
        verify_recipe(debian_packages,args.repo,gate,args.evidence_dir)
        cfg=root/"preseed.cfg";cfg.write_text(preseed(source_path("linux-elevhub/testmiljoe/vm/preseed-usb.skabelon.cfg",source),payload_sha,debian_packages))
        copy(cfg,args.evidence_dir/"preseed.cfg")
        helper=source_path("linux-elevhub/testmiljoe/vaert/byg-usb-iso.sh",source)
        script=root/"build-hybrid.sh"
        script.write_text(helper.read_text().replace("menu label ^ELEVHUB automatisk installation","menu label ^Makervaerkstedet installation - SLETTER VALGT DISK"))
        provenance["linux-elevhub/testmiljoe/vaert/byg-usb-iso.sh"]=sha(helper)
        partial=args.output.with_suffix(".iso.part")
        log=args.evidence_dir/"xorriso-build.log"
        with log.open("w") as stream:
            subprocess.run(["/bin/bash",str(script),str(args.base_iso),str(cfg),str(partial),"Makervaerkstedet",str(extra)],check=True,stdout=stream,stderr=subprocess.STDOUT,env={**os.environ,"TMPDIR":str(root)})
        # Read the built image back through xorriso, including the modified initrd.
        extracted=root/"extracted";extracted.mkdir()
        subprocess.run(["xorriso","-osirrox","on","-indev",str(partial),"-extract","/elevhub",str(extracted/"elevhub"),"-extract","/install.amd/initrd.gz",str(extracted/"initrd.gz")],check=True,capture_output=True)
        if sha(extracted/"elevhub/payload.tar.gz")!=payload_sha:raise ValueError("iso_payload_hash_mismatch")
        initrd=gzip.decompress((extracted/"initrd.gz").read_bytes())
        for expected in (cfg.read_bytes(),(extra/"partman-disk-guard.sh").read_bytes()):
            if expected not in initrd:raise ValueError("iso_initrd_expected_input_missing")
        boot=subprocess.check_output(["xorriso","-indev",str(partial),"-report_el_torito","plain"],stderr=subprocess.STDOUT,text=True)
        if "BIOS" not in boot or "UEFI" not in boot:raise ValueError("missing_hybrid_boot_entries")
        (args.evidence_dir/"boot-records.txt").write_text(boot)
        os.replace(partial,args.output)
        receipt={"schema":2 if args.release_set=='base' else 1,"output":args.output.name,"sha256":sha(args.output),"bytes":args.output.stat().st_size,"base_iso_sha256":BASE_SHA,"release_gate_sha256":args.release_receipt_sha256,"payload_sha256":payload_sha,"packages":packages,"extra_debian_dependencies":list(EXTRA_DEBIAN),"disk_guard_sha256":{name:sha(extra/name) for name in ("partman-disk-guard.sh","select-install-disk.sh","disk-selection.templates")},"shell_line_endings":"LF","mirror_required":True,"school_credentials":False,"boot_tested":False,"installed":False,"public_inputs":provenance}
        receipt["extra_debian_dependencies"].extend(hardware_packages(hardware))
        if args.release_set=='base':receipt['release_set']='base'
        (args.evidence_dir/"iso-build.json").write_text(json.dumps(receipt,indent=2)+"\n")
        print(json.dumps({k:receipt[k] for k in ("output","sha256","bytes","mirror_required","boot_tested","installed")}))

def argument_parser():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("base-iso","repo","release-receipt","output","evidence-dir"):p.add_argument("--"+name,type=Path,required=True)
    p.add_argument("--release-receipt-sha256",required=True);p.add_argument("--source-root",type=Path,default=Path(__file__).resolve().parents[4])
    p.add_argument('--release-set',choices=('base','legacy'),default='base')
    return p


def main():
    build(argument_parser().parse_args())
if __name__=="__main__":main()
