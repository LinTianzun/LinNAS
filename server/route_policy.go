package main

import (
	"strings"
	"sync"
)

// routePolicyMap 由 apiRoutes() 构建的「METHOD path → apiRouteRole」查找表。
// 每次请求在 authorize 里查表而不是手写 if 分支,保证路由表是唯一决策来源。
// 用 sync.Once 惰性构建(Server 实例共享同一静态路由定义,无状态差异)。
var (
	routePolicyOnce sync.Once
	routePolicy     map[string]apiRouteRole
)

// routeRoleFor 返回 method+path 对应的角色要求;第二个返回值 false 表示该路由
// 不在表中(未知路由),此时应 fail-closed 拒绝。
func routeRoleFor(method, path string) (apiRouteRole, bool) {
	routePolicyOnce.Do(func() {
		routePolicy = make(map[string]apiRouteRole)
		s := &Server{} // 仅用于读取静态路由定义;apiRoutes() 不访问任何状态
		for _, rt := range s.apiRoutes() {
			key := rt.Method + " " + rt.Pattern
			routePolicy[key] = rt.Role
		}
	})
	key := method + " " + path
	if r, ok := routePolicy[key]; ok {
		return r, true
	}
	// 方法大小写归一化(客户端可能发 lowercase)。
	key = strings.ToUpper(method) + " " + path
	if r, ok := routePolicy[key]; ok {
		return r, true
	}
	return roleUnknown, false
}
